import { Kafka, Producer } from "kafkajs";
import { MarketTick, Order } from "@orderbook/shared";
import { AppConfig } from "../config.js";

export interface EventBus {
  mode: "kafka" | "memory";
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  publishTick(tick: MarketTick): Promise<void>;
  publishOrder(order: Order): Promise<void>;
}

export class MemoryEventBus implements EventBus {
  mode: "memory" = "memory";
  public readonly ticks: MarketTick[] = [];
  public readonly orders: Order[] = [];

  async connect() {
    return undefined;
  }

  async disconnect() {
    return undefined;
  }

  async publishTick(tick: MarketTick) {
    this.ticks.push(tick);
    if (this.ticks.length > 5000) this.ticks.shift();
  }

  async publishOrder(order: Order) {
    this.orders.push(order);
    if (this.orders.length > 5000) this.orders.shift();
  }
}

export class KafkaEventBus implements EventBus {
  mode: "kafka" = "kafka";
  private producer?: Producer;

  constructor(private readonly config: AppConfig) {}

  async connect() {
    const kafka = new Kafka({
      clientId: this.config.kafkaClientId,
      brokers: this.config.kafkaBrokers,
      retry: { retries: 5 }
    });

    this.producer = kafka.producer({
      allowAutoTopicCreation: true,
      idempotent: true,
      maxInFlightRequests: 1
    });
    await this.producer.connect();
  }

  async disconnect() {
    if (this.producer) await this.producer.disconnect();
  }

  async publishTick(tick: MarketTick) {
    await this.producer?.send({
      topic: this.config.kafkaTopicTicks,
      messages: [
        {
          key: String(tick.token),
          value: JSON.stringify(tick),
          timestamp: String(Date.parse(tick.exchangeTimestamp))
        }
      ]
    });
  }

  async publishOrder(order: Order) {
    await this.producer?.send({
      topic: this.config.kafkaTopicOrders,
      messages: [
        {
          key: order.orderId,
          value: JSON.stringify(order),
          timestamp: String(Date.parse(order.updatedAt))
        }
      ]
    });
  }
}

export const createEventBus = async (config: AppConfig): Promise<EventBus> => {
  if (!config.kafkaBrokers.length) return new MemoryEventBus();

  const kafkaBus = new KafkaEventBus(config);
  try {
    await kafkaBus.connect();
    return kafkaBus;
  } catch (error) {
    if (config.requireInfra) throw error;
    return new MemoryEventBus();
  }
};
