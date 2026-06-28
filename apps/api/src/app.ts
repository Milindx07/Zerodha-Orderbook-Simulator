import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import Fastify, { FastifyInstance } from "fastify";
import type { SystemStatus } from "@orderbook/shared";
import { WebSocket } from "ws";
import { z } from "zod";
import { AppConfig, getConfig } from "./config.js";
import { instruments } from "./domain/instruments.js";
import { createEventBus, EventBus } from "./services/eventBus.js";
import { MarketDataSimulator } from "./services/marketSimulator.js";
import { OrderService } from "./services/orderService.js";
import { createStore, TradingStore } from "./services/store.js";

interface BuildOptions {
  config?: Partial<AppConfig>;
  autoStart?: boolean;
  eventBus?: EventBus;
  store?: TradingStore;
}

export interface TradingApp {
  app: FastifyInstance;
  simulator: MarketDataSimulator;
  orderService: OrderService;
  store: TradingStore;
  eventBus: EventBus;
  close(): Promise<void>;
}

const orderPatchSchema = z.object({
  quantity: z.number().int().positive().optional(),
  price: z.number().positive().optional(),
  triggerPrice: z.number().positive().optional(),
  validity: z.enum(["DAY", "IOC", "TTL"]).optional(),
  validityTtl: z.number().int().min(1).max(999).optional(),
  product: z.enum(["CNC", "MIS", "NRML"]).optional(),
  orderType: z.enum(["MARKET", "LIMIT", "SL", "SL-M"]).optional(),
  tag: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/).optional()
});

const orderCapabilities: SystemStatus["orderCapabilities"] = {
  orderTypes: ["MARKET", "LIMIT", "SL", "SL-M"],
  products: ["CNC", "MIS", "NRML"],
  validity: ["DAY", "IOC", "TTL"],
  ttlRangeMinutes: {
    min: 1,
    max: 999,
    defaultValue: 5
  },
  triggerOrderTypes: ["SL", "SL-M"],
  tagPresets: ["intraday", "delivery", "hedge", "scalp", "basket", "api"],
  tagMaxLength: 20
};

const numberQuery = (value: unknown, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const sendJson = (socket: WebSocket, payload: unknown) => {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify(payload));
  }
};

export const buildApp = async (options: BuildOptions = {}): Promise<TradingApp> => {
  const config = { ...getConfig(), ...options.config };
  const eventBus = options.eventBus ?? (await createEventBus(config));
  const store = options.store ?? (await createStore(config.databaseUrls, config.requireInfra, instruments));
  const simulator = new MarketDataSimulator(config, instruments, eventBus, store);
  const orderService = new OrderService(instruments, store, eventBus);

  for (const tick of simulator.latestTicks()) orderService.recordTick(tick);

  const app = Fastify({
    logger:
      config.nodeEnv === "test"
        ? false
        : {
            level: "info",
            transport: {
              target: "pino-pretty",
              options: { colorize: true, singleLine: true }
            }
          }
  });

  await app.register(cors, {
    origin: config.corsOrigin === "*" ? true : config.corsOrigin,
    credentials: true
  });
  await app.register(websocket);

  const marketClients = new Map<WebSocket, Set<number> | undefined>();
  const orderClients = new Set<WebSocket>();

  const systemStatus = async (): Promise<SystemStatus> => {
    const engine = simulator.status(marketClients.size + orderClients.size);
    return {
      backend: {
        ok: true,
        service: "orderbook-api",
        uptime: process.uptime(),
        timestamp: new Date().toISOString()
      },
      websocket: {
        marketClients: marketClients.size,
        orderClients: orderClients.size,
        totalClients: marketClients.size + orderClients.size
      },
      eventBus: {
        mode: eventBus.mode,
        label: eventBus.mode === "kafka" ? "Kafka" : "Memory",
        topicHint:
          eventBus.mode === "kafka"
            ? `${config.kafkaTopicTicks}, ${config.kafkaTopicOrders}`
            : "In-process event log fallback"
      },
      storage: {
        mode: store.mode,
        label: store.mode === "postgres" ? "PostgreSQL" : "Memory",
        shards: await store.stats()
      },
      engine,
      orderCapabilities
    };
  };

  simulator.on("tick", (tick) => {
    orderService.recordTick(tick);
    for (const [socket, tokens] of marketClients) {
      if (!tokens || tokens.has(tick.token)) {
        sendJson(socket, { channel: "market", event: "tick", data: tick });
      }
    }
  });

  orderService.on("order", (order) => {
    for (const socket of orderClients) {
      sendJson(socket, { channel: "orders", event: "order", data: order });
    }
  });

  orderService.on("audit", (event) => {
    for (const socket of orderClients) {
      sendJson(socket, { channel: "system", event: "audit", data: event });
    }
  });

  app.setErrorHandler((error, _request, reply) => {
    if (error instanceof z.ZodError) {
      reply.status(400).send({ error: "Validation failed", issues: error.issues });
      return;
    }
    const message = error instanceof Error ? error.message : "Unexpected server error";
    const statusCode =
      typeof (error as { statusCode?: unknown }).statusCode === "number"
        ? (error as { statusCode: number }).statusCode
        : 500;
    reply.status(statusCode).send({ error: message });
  });

  app.get("/health", async () => ({
    ok: true,
    service: "orderbook-api",
    uptime: process.uptime(),
    engine: simulator.status(marketClients.size + orderClients.size)
  }));

  app.get("/api/system/status", systemStatus);

  app.get("/api/bootstrap", async () => ({
    instruments,
    ticks: simulator.latestTicks(),
    orders: await orderService.listOrders(200),
    positions: orderService.positions(),
    portfolio: orderService.portfolio(),
    engine: simulator.status(marketClients.size + orderClients.size),
    shards: await store.stats(),
    audit: await store.listAudit(80)
  }));

  app.get("/api/instruments", async () => instruments);

  app.get("/api/ticks", async (request) => {
    const query = request.query as { limit?: string };
    const stored = await store.listTicks(numberQuery(query.limit, 200));
    return stored.length ? stored : simulator.latestTicks();
  });

  app.get("/api/orders", async (request) => {
    const query = request.query as { limit?: string };
    return orderService.listOrders(numberQuery(query.limit, 200));
  });

  app.post("/api/orders", async (request, reply) => {
    const order = await orderService.placeOrder(request.body);
    reply.status(order.status === "REJECTED" ? 422 : 201).send(order);
  });

  app.patch("/api/orders/:orderId", async (request, reply) => {
    const { orderId } = request.params as { orderId: string };
    const patch = orderPatchSchema.parse(request.body ?? {});
    const order = await orderService.modifyOrder(orderId, patch);
    if (!order) {
      reply.status(404).send({ error: "Order not found" });
      return;
    }
    reply.send(order);
  });

  app.patch("/api/orders/:orderId/cancel", async (request, reply) => {
    const { orderId } = request.params as { orderId: string };
    const order = await orderService.cancelOrder(orderId);
    if (!order) {
      reply.status(404).send({ error: "Order not found" });
      return;
    }
    reply.send(order);
  });

  app.get("/api/positions", async () => orderService.positions());
  app.get("/api/portfolio", async () => orderService.portfolio());
  app.get("/api/audit", async (request) => {
    const query = request.query as { limit?: string };
    return store.listAudit(numberQuery(query.limit, 100));
  });
  app.get("/api/shards", async () => store.stats());
  app.get("/api/simulation/status", async () => simulator.status(marketClients.size + orderClients.size));

  app.post("/api/simulation/start", async () => {
    simulator.start();
    await orderService.audit("SYSTEM", "Market data stream started", { running: true });
    return simulator.status(marketClients.size + orderClients.size);
  });

  app.post("/api/simulation/stop", async () => {
    simulator.stop();
    await orderService.audit("SYSTEM", "Market data stream stopped", { running: false });
    return simulator.status(marketClients.size + orderClients.size);
  });

  app.post("/api/simulation/burst", async (request) => {
    const body = (request.body ?? {}) as { multiplier?: number };
    const multiplier = Number.isFinite(body.multiplier) ? Math.max(1, Math.min(250, Number(body.multiplier))) : 60;
    await simulator.burst(multiplier);
    await orderService.audit("SYSTEM", "Peak market burst simulated", { multiplier });
    return simulator.status(marketClients.size + orderClients.size);
  });

  app.post("/api/simulation/reset", async () => {
    simulator.reset();
    orderService.reset();
    await store.clear();
    for (const tick of simulator.latestTicks()) orderService.recordTick(tick);
    await orderService.audit("SYSTEM", "Simulator state reset", {});
    return {
      instruments,
      ticks: simulator.latestTicks(),
      engine: simulator.status(marketClients.size + orderClients.size),
      shards: await store.stats()
    };
  });

  app.get("/ws/market", { websocket: true }, (socket) => {
    marketClients.set(socket, undefined);
    sendJson(socket, { channel: "market", event: "snapshot", data: simulator.latestTicks() });

    socket.on("message", (raw) => {
      try {
        const parsed = JSON.parse(raw.toString()) as { type?: string; tokens?: number[] };
        if (parsed.type === "subscribe" && Array.isArray(parsed.tokens)) {
          marketClients.set(socket, new Set(parsed.tokens));
          sendJson(socket, {
            channel: "system",
            event: "subscription",
            data: { tokens: parsed.tokens }
          });
        }
      } catch {
        sendJson(socket, { channel: "system", event: "error", data: { message: "Invalid WebSocket payload" } });
      }
    });

    socket.on("close", () => {
      marketClients.delete(socket);
    });
  });

  app.get("/ws/orders", { websocket: true }, (socket) => {
    orderClients.add(socket);
    sendJson(socket, { channel: "orders", event: "snapshot", data: [] });
    socket.on("close", () => {
      orderClients.delete(socket);
    });
  });

  if (options.autoStart) simulator.start();

  return {
    app,
    simulator,
    orderService,
    store,
    eventBus,
    async close() {
      simulator.stop();
      await app.close();
      await eventBus.disconnect();
      await store.close();
    }
  };
};
