import { EventEmitter } from "node:events";
import { performance } from "node:perf_hooks";
import { nanoid } from "nanoid";
import { z } from "zod";
import {
  AuditEvent,
  Instrument,
  MarketTick,
  Order,
  OrderRequest,
  OrderStatus,
  roundToTick
} from "@orderbook/shared";
import { EventBus } from "./eventBus.js";
import { PositionBook } from "./positionBook.js";
import { TradingStore } from "./store.js";

type OrderEvents = {
  order: [Order];
  audit: [AuditEvent];
};

const orderSchema = z.object({
  token: z.number().int().positive(),
  tradingsymbol: z.string().min(1),
  exchange: z.enum(["NSE", "BSE"]),
  transactionType: z.enum(["BUY", "SELL"]),
  orderType: z.enum(["MARKET", "LIMIT", "SL", "SL-M"]),
  product: z.enum(["CNC", "MIS", "NRML"]),
  validity: z.enum(["DAY", "IOC", "TTL"]),
  validityTtl: z.number().int().min(1).max(999).optional(),
  quantity: z.number().int().positive().max(100000),
  price: z.number().positive().optional(),
  triggerPrice: z.number().positive().optional(),
  disclosedQuantity: z.number().int().positive().optional(),
  tag: z.string().regex(/^[A-Za-z0-9_-]{1,20}$/).optional(),
  clientId: z.string().max(64).optional()
});

export class OrderService extends EventEmitter<OrderEvents> {
  private latestTicks = new Map<number, MarketTick>();
  private positionBook = new PositionBook();

  constructor(
    private readonly instruments: Instrument[],
    private readonly store: TradingStore,
    private readonly eventBus: EventBus
  ) {
    super();
  }

  recordTick(tick: MarketTick) {
    this.latestTicks.set(tick.token, tick);
    this.positionBook.applyTick(tick);
  }

  reset() {
    this.latestTicks.clear();
    this.positionBook.reset();
  }

  async placeOrder(input: unknown): Promise<Order> {
    const started = performance.now();
    const request = orderSchema.parse(input);
    const instrument = this.instruments.find((item) => item.token === request.token);
    const latestTick = this.latestTicks.get(request.token);
    const now = new Date().toISOString();

    let order: Order;
    if (!instrument || instrument.tradingsymbol !== request.tradingsymbol) {
      order = this.createRejectedOrder(request, "Instrument token and trading symbol do not match", started, now);
    } else if (!latestTick) {
      order = this.createRejectedOrder(request, "No live market tick is available for this instrument", started, now);
    } else {
      order = this.evaluateOrder(request, latestTick, started, now);
    }

    await this.store.saveOrder(order);
    await this.eventBus.publishOrder(order);
    this.positionBook.applyOrder(order);
    this.emit("order", order);
    await this.audit("ORDER", `${order.transactionType} ${order.quantity} ${order.tradingsymbol} ${order.status}`, {
      orderId: order.orderId,
      status: order.status
    });
    return order;
  }

  async cancelOrder(orderId: string): Promise<Order | undefined> {
    const orders = await this.store.listOrders(1000);
    const order = orders.find((item) => item.orderId === orderId);
    if (!order) return undefined;

    if (!["OPEN", "TRIGGER PENDING", "PARTIAL"].includes(order.status)) {
      return order;
    }

    const updated: Order = {
      ...order,
      status: "CANCELLED",
      pendingQuantity: 0,
      updatedAt: new Date().toISOString()
    };
    await this.store.updateOrder(updated);
    await this.eventBus.publishOrder(updated);
    this.emit("order", updated);
    await this.audit("ORDER", `Cancelled ${updated.orderId}`, { orderId: updated.orderId });
    return updated;
  }

  async modifyOrder(orderId: string, patch: Partial<OrderRequest>): Promise<Order | undefined> {
    const orders = await this.store.listOrders(1000);
    const order = orders.find((item) => item.orderId === orderId);
    if (!order) return undefined;
    if (!["OPEN", "TRIGGER PENDING"].includes(order.status)) return order;

    const updatedRequest = {
      ...order,
      ...patch,
      quantity: patch.quantity ?? order.quantity,
      price: patch.price ?? order.price,
      triggerPrice: patch.triggerPrice ?? order.triggerPrice
    };
    const latestTick = this.latestTicks.get(order.token);
    if (!latestTick) return order;

    const evaluated = this.evaluateOrder(updatedRequest, latestTick, performance.now(), order.createdAt);
    const updated: Order = {
      ...evaluated,
      orderId: order.orderId,
      createdAt: order.createdAt,
      updatedAt: new Date().toISOString()
    };

    await this.store.updateOrder(updated);
    await this.eventBus.publishOrder(updated);
    this.positionBook.applyOrder(updated);
    this.emit("order", updated);
    await this.audit("ORDER", `Modified ${updated.orderId}`, { orderId: updated.orderId, status: updated.status });
    return updated;
  }

  async listOrders(limit = 200) {
    return this.store.listOrders(limit);
  }

  positions() {
    return this.positionBook.list();
  }

  portfolio() {
    return this.positionBook.summary();
  }

  async audit(type: AuditEvent["type"], message: string, payload: Record<string, unknown>) {
    const event: AuditEvent = {
      id: nanoid(16),
      type,
      message,
      payload,
      createdAt: new Date().toISOString()
    };
    await this.store.saveAudit(event);
    this.emit("audit", event);
    return event;
  }

  private evaluateOrder(request: OrderRequest, latestTick: MarketTick, started: number, createdAt: string): Order {
    const bestAsk = latestTick.depth.sell[0]?.price ?? latestTick.lastPrice;
    const bestBid = latestTick.depth.buy[0]?.price ?? latestTick.lastPrice;
    let status: OrderStatus = "OPEN";
    let averagePrice = 0;
    let filledQuantity = 0;
    let pendingQuantity = request.quantity;
    let rejectionReason: string | undefined;

    if (request.disclosedQuantity && request.disclosedQuantity > request.quantity) {
      status = "REJECTED";
      rejectionReason = "Disclosed quantity cannot exceed order quantity";
      pendingQuantity = 0;
    } else if (request.orderType === "MARKET") {
      status = "COMPLETE";
      averagePrice = request.transactionType === "BUY" ? bestAsk : bestBid;
      filledQuantity = request.quantity;
      pendingQuantity = 0;
    } else if (request.orderType === "LIMIT") {
      const price = request.price;
      if (!price) {
        status = "REJECTED";
        rejectionReason = "Limit price is required";
        pendingQuantity = 0;
      } else {
        const crossesBook =
          request.transactionType === "BUY" ? price >= bestAsk : price <= bestBid;
        if (crossesBook) {
          status = "COMPLETE";
          averagePrice = request.transactionType === "BUY" ? bestAsk : bestBid;
          filledQuantity = request.quantity;
          pendingQuantity = 0;
        }
      }
    } else {
      const triggerPrice = request.triggerPrice;
      if (!triggerPrice) {
        status = "REJECTED";
        rejectionReason = "Trigger price is required";
        pendingQuantity = 0;
      } else {
        const triggered =
          request.transactionType === "BUY"
            ? latestTick.lastPrice >= triggerPrice
            : latestTick.lastPrice <= triggerPrice;
        if (!triggered) {
          status = "TRIGGER PENDING";
        } else if (request.orderType === "SL-M") {
          status = "COMPLETE";
          averagePrice = request.transactionType === "BUY" ? bestAsk : bestBid;
          filledQuantity = request.quantity;
          pendingQuantity = 0;
        } else if (request.price) {
          const crossesBook =
            request.transactionType === "BUY" ? request.price >= bestAsk : request.price <= bestBid;
          status = crossesBook ? "COMPLETE" : "OPEN";
          averagePrice = crossesBook ? (request.transactionType === "BUY" ? bestAsk : bestBid) : 0;
          filledQuantity = crossesBook ? request.quantity : 0;
          pendingQuantity = crossesBook ? 0 : request.quantity;
        } else {
          status = "REJECTED";
          rejectionReason = "Stop-limit price is required";
          pendingQuantity = 0;
        }
      }
    }

    if (request.validity === "TTL" && !request.validityTtl) {
      status = "REJECTED";
      rejectionReason = "TTL validity requires validityTtl in minutes";
      filledQuantity = 0;
      averagePrice = 0;
      pendingQuantity = 0;
    } else if (request.validity === "IOC" && ["OPEN", "TRIGGER PENDING"].includes(status)) {
      status = "CANCELLED";
      pendingQuantity = 0;
    }

    const price = request.price ? roundToTick(request.price) : undefined;
    const triggerPrice = request.triggerPrice ? roundToTick(request.triggerPrice) : undefined;
    const updatedAt = new Date().toISOString();

    return {
      ...request,
      price,
      triggerPrice,
      orderId: this.nextOrderId(),
      status,
      averagePrice: Number(averagePrice.toFixed(2)),
      filledQuantity,
      pendingQuantity,
      rejectionReason,
      createdAt,
      updatedAt,
      latencyMs: Number((performance.now() - started).toFixed(3))
    };
  }

  private createRejectedOrder(request: OrderRequest, rejectionReason: string, started: number, now: string): Order {
    return {
      ...request,
      orderId: this.nextOrderId(),
      status: "REJECTED",
      averagePrice: 0,
      filledQuantity: 0,
      pendingQuantity: 0,
      rejectionReason,
      createdAt: now,
      updatedAt: now,
      latencyMs: Number((performance.now() - started).toFixed(3))
    };
  }

  private nextOrderId() {
    const stamp = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);
    return `OMS${stamp}${nanoid(6).toUpperCase()}`;
  }
}
