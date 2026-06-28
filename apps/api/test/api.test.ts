import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildApp, TradingApp } from "../src/app.js";

let tradingApp: TradingApp;

const postJson = (url: string, payload?: unknown) =>
  tradingApp.app.inject({
    method: "POST",
    url,
    headers: { "content-type": "application/json" },
    payload: payload ? JSON.stringify(payload) : undefined
  });

beforeEach(async () => {
  tradingApp = await buildApp({
    autoStart: false,
    config: {
      nodeEnv: "test",
      kafkaBrokers: [],
      databaseUrls: [],
      requireInfra: false,
      simulationIntervalMs: 1000,
      simulationBatchSize: 3
    }
  });
});

afterEach(async () => {
  await tradingApp.close();
});

describe("orderbook api", () => {
  it("returns bootstrap state with instruments and live ticks", async () => {
    const response = await tradingApp.app.inject({ method: "GET", url: "/api/bootstrap" });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.instruments.length).toBeGreaterThan(4);
    expect(payload.ticks.length).toBe(payload.instruments.length);
    expect(payload.engine.databaseMode).toBe("memory");
  });

  it("returns backend, websocket, event bus, storage, and order capability status", async () => {
    const response = await tradingApp.app.inject({ method: "GET", url: "/api/system/status" });
    expect(response.statusCode).toBe(200);
    const payload = response.json();
    expect(payload.backend.ok).toBe(true);
    expect(payload.websocket.totalClients).toBe(0);
    expect(payload.eventBus.label).toBe("Memory");
    expect(payload.storage.label).toBe("Memory");
    expect(payload.orderCapabilities.validity).toContain("TTL");
    expect(payload.orderCapabilities.tagMaxLength).toBe(20);
  });

  it("places a market order and updates positions", async () => {
    const bootstrap = (await tradingApp.app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    const instrument = bootstrap.instruments.find((item: { tradingsymbol: string }) => item.tradingsymbol === "RELIANCE");

    const response = await postJson("/api/orders", {
      token: instrument.token,
      tradingsymbol: instrument.tradingsymbol,
      exchange: instrument.exchange,
      transactionType: "BUY",
      orderType: "MARKET",
      product: "MIS",
      validity: "DAY",
      quantity: 10,
      tag: "test"
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().status).toBe("COMPLETE");

    const positions = (await tradingApp.app.inject({ method: "GET", url: "/api/positions" })).json();
    expect(positions[0].quantity).toBe(10);
  });

  it("cancels a resting limit order", async () => {
    const bootstrap = (await tradingApp.app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    const instrument = bootstrap.instruments.find((item: { tradingsymbol: string }) => item.tradingsymbol === "INFY");

    const placed = await postJson("/api/orders", {
      token: instrument.token,
      tradingsymbol: instrument.tradingsymbol,
      exchange: instrument.exchange,
      transactionType: "BUY",
      orderType: "LIMIT",
      product: "CNC",
      validity: "DAY",
      quantity: 2,
      price: 1
    });

    expect(placed.statusCode).toBe(201);
    expect(placed.json().status).toBe("OPEN");

    const cancelled = await tradingApp.app.inject({
      method: "PATCH",
      url: `/api/orders/${placed.json().orderId}/cancel`
    });

    expect(cancelled.statusCode).toBe(200);
    expect(cancelled.json().status).toBe("CANCELLED");
  });

  it("accepts real-world TTL validity with minutes", async () => {
    const bootstrap = (await tradingApp.app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    const instrument = bootstrap.instruments.find((item: { tradingsymbol: string }) => item.tradingsymbol === "ITC");

    const response = await postJson("/api/orders", {
      token: instrument.token,
      tradingsymbol: instrument.tradingsymbol,
      exchange: instrument.exchange,
      transactionType: "BUY",
      orderType: "LIMIT",
      product: "MIS",
      validity: "TTL",
      validityTtl: 5,
      quantity: 1,
      price: 1,
      tag: "scalp"
    });

    expect(response.statusCode).toBe(201);
    expect(response.json().validity).toBe("TTL");
    expect(response.json().validityTtl).toBe(5);
    expect(response.json().status).toBe("OPEN");
  });

  it("accepts concurrent high-volume order placement", async () => {
    const bootstrap = (await tradingApp.app.inject({ method: "GET", url: "/api/bootstrap" })).json();
    const instrument = bootstrap.instruments.find((item: { tradingsymbol: string }) => item.tradingsymbol === "SBIN");

    const responses = await Promise.all(
      Array.from({ length: 250 }, (_, index) =>
        postJson("/api/orders", {
          token: instrument.token,
          tradingsymbol: instrument.tradingsymbol,
          exchange: instrument.exchange,
          transactionType: index % 2 === 0 ? "BUY" : "SELL",
          orderType: "MARKET",
          product: "MIS",
          validity: "DAY",
          quantity: 1,
          tag: `load-${index}`
        })
      )
    );

    expect(responses.every((response) => response.statusCode === 201)).toBe(true);
    const orders = (await tradingApp.app.inject({ method: "GET", url: "/api/orders?limit=300" })).json();
    expect(orders.length).toBe(250);
  });

  it("processes a burst without dropping in normal backlog limits", async () => {
    const response = await postJson("/api/simulation/burst", { multiplier: 5 });
    expect(response.statusCode).toBe(200);
    expect(response.json().ticksProcessed).toBeGreaterThan(0);
    expect(response.json().ticksDropped).toBe(0);
  });

  it("starts and stops the simulator through control endpoints", async () => {
    const started = await postJson("/api/simulation/start", {});
    expect(started.statusCode).toBe(200);
    expect(started.json().running).toBe(true);

    const stopped = await postJson("/api/simulation/stop", {});
    expect(stopped.statusCode).toBe(200);
    expect(stopped.json().running).toBe(false);
  });
});
