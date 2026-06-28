import { EventEmitter } from "node:events";
import { nanoid } from "nanoid";
import { Instrument, MarketTick, roundToTick } from "@orderbook/shared";
import { AppConfig } from "../config.js";
import { buildDepth, initialTickFor } from "../domain/instruments.js";
import { EventBus } from "./eventBus.js";
import { TradingStore } from "./store.js";

type MarketEvents = {
  tick: [MarketTick];
};

const randomBetween = (min: number, max: number) => min + Math.random() * (max - min);

export class MarketDataSimulator extends EventEmitter<MarketEvents> {
  private latest = new Map<number, MarketTick>();
  private timer?: NodeJS.Timeout;
  private sequence = 0;
  private inflight = 0;
  private ticksProcessed = 0;
  private ticksDropped = 0;
  private latencySamples: number[] = [];
  private lastTickAt?: string;

  constructor(
    private readonly config: AppConfig,
    private readonly instruments: Instrument[],
    private readonly eventBus: EventBus,
    private readonly store: TradingStore
  ) {
    super();
    for (const instrument of instruments) {
      const tick = initialTickFor(instrument, this.sequence++);
      this.latest.set(instrument.token, tick);
    }
  }

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => void this.generateBatch(this.config.simulationBatchSize), this.config.simulationIntervalMs);
  }

  stop() {
    if (!this.timer) return;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  reset() {
    this.stop();
    this.latest.clear();
    this.sequence = 0;
    this.inflight = 0;
    this.ticksProcessed = 0;
    this.ticksDropped = 0;
    this.latencySamples = [];
    this.lastTickAt = undefined;
    for (const instrument of this.instruments) {
      const tick = initialTickFor(instrument, this.sequence++);
      this.latest.set(instrument.token, tick);
    }
  }

  async burst(multiplier = 60) {
    await this.generateBatch(this.config.simulationBatchSize * multiplier);
  }

  latestTicks() {
    return Array.from(this.latest.values()).sort((a, b) => a.tradingsymbol.localeCompare(b.tradingsymbol));
  }

  latestTick(token: number) {
    return this.latest.get(token);
  }

  status(wsClients: number) {
    const averageLatencyMs =
      this.latencySamples.length === 0
        ? 0
        : this.latencySamples.reduce((sum, value) => sum + value, 0) / this.latencySamples.length;

    return {
      running: Boolean(this.timer),
      ticksProcessed: this.ticksProcessed,
      ticksDropped: this.ticksDropped,
      wsClients,
      kafkaMode: this.eventBus.mode,
      databaseMode: this.store.mode,
      averageLatencyMs: Number(averageLatencyMs.toFixed(3)),
      lastTickAt: this.lastTickAt
    };
  }

  private async generateBatch(count: number) {
    if (this.inflight + count > this.config.maxWsBacklog) {
      this.ticksDropped += count;
      return;
    }

    this.inflight += count;
    const batch = Array.from({ length: count }, () => this.nextTick());

    await Promise.all(
      batch.map(async (tick) => {
        const started = performance.now();
        this.latest.set(tick.token, tick);
        this.emit("tick", tick);
        await Promise.all([this.eventBus.publishTick(tick), this.store.saveTick(tick)]);
        this.latencySamples.push(performance.now() - started);
        if (this.latencySamples.length > 200) this.latencySamples.shift();
        this.ticksProcessed += 1;
        this.lastTickAt = tick.exchangeTimestamp;
        this.inflight -= 1;
      })
    );
  }

  private nextTick(): MarketTick {
    const instrument = this.instruments[Math.floor(Math.random() * this.instruments.length)];
    if (!instrument) throw new Error("No instruments configured");

    const previous = this.latest.get(instrument.token) ?? initialTickFor(instrument, this.sequence);
    const direction = Math.random() > 0.5 ? 1 : -1;
    const shock = randomBetween(0.05, instrument.referenceVolatility * previous.lastPrice);
    const lastPrice = Math.max(
      instrument.tickSize,
      roundToTick(previous.lastPrice + direction * shock, instrument.tickSize)
    );

    const high = Math.max(previous.high, lastPrice);
    const low = Math.min(previous.low, lastPrice);
    const now = new Date();

    return {
      id: nanoid(16),
      token: instrument.token,
      tradingsymbol: instrument.tradingsymbol,
      exchange: instrument.exchange,
      lastPrice,
      changePct: Number((((lastPrice - instrument.dayOpen) / instrument.dayOpen) * 100).toFixed(3)),
      volume: previous.volume + Math.floor(randomBetween(10, 9000)),
      high,
      low,
      open: instrument.dayOpen,
      close: previous.close,
      depth: buildDepth(lastPrice, instrument.tickSize),
      exchangeTimestamp: now.toISOString(),
      processedAtNs: process.hrtime.bigint().toString(),
      sequence: this.sequence++
    };
  }
}
