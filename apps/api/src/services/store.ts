import { Pool } from "pg";
import { AuditEvent, Instrument, MarketTick, Order, ShardStats } from "@orderbook/shared";

export interface TradingStore {
  mode: "postgres" | "memory";
  init(instruments: Instrument[]): Promise<void>;
  close(): Promise<void>;
  clear(): Promise<void>;
  saveTick(tick: MarketTick): Promise<void>;
  listTicks(limit?: number): Promise<MarketTick[]>;
  saveOrder(order: Order): Promise<void>;
  updateOrder(order: Order): Promise<void>;
  listOrders(limit?: number): Promise<Order[]>;
  saveAudit(event: AuditEvent): Promise<void>;
  listAudit(limit?: number): Promise<AuditEvent[]>;
  stats(): Promise<ShardStats[]>;
}

interface MemoryShard {
  ticks: MarketTick[];
  orders: Map<string, Order>;
  audit: AuditEvent[];
  instruments: Set<string>;
}

const sortNewest = <T extends { createdAt?: string; exchangeTimestamp?: string; updatedAt?: string }>(items: T[]) =>
  items.sort((a, b) => {
    const left = Date.parse(a.createdAt ?? a.updatedAt ?? a.exchangeTimestamp ?? "");
    const right = Date.parse(b.createdAt ?? b.updatedAt ?? b.exchangeTimestamp ?? "");
    return right - left;
  });

export const shardForToken = (token: number, shardCount: number) => {
  const hash = String(token)
    .split("")
    .reduce((sum, digit) => sum + Number(digit), 0);
  return Math.abs(hash) % shardCount;
};

export class MemoryStore implements TradingStore {
  mode: "memory" = "memory";
  private shards: MemoryShard[];

  constructor(private readonly shardCount = 2) {
    this.shards = Array.from({ length: shardCount }, () => ({
      ticks: [],
      orders: new Map(),
      audit: [],
      instruments: new Set()
    }));
  }

  async init(instruments: Instrument[]) {
    for (const instrument of instruments) {
      this.shards[shardForToken(instrument.token, this.shardCount)]?.instruments.add(instrument.tradingsymbol);
    }
  }

  async close() {
    return undefined;
  }

  async clear() {
    for (const shard of this.shards) {
      shard.ticks = [];
      shard.orders.clear();
      shard.audit = [];
    }
  }

  async saveTick(tick: MarketTick) {
    const shard = this.shards[shardForToken(tick.token, this.shardCount)];
    if (!shard) return;
    shard.ticks.push(tick);
    if (shard.ticks.length > 3000) shard.ticks.shift();
  }

  async listTicks(limit = 200) {
    return sortNewest(this.shards.flatMap((shard) => shard.ticks)).slice(0, limit);
  }

  async saveOrder(order: Order) {
    const shard = this.shards[shardForToken(order.token, this.shardCount)];
    shard?.orders.set(order.orderId, order);
  }

  async updateOrder(order: Order) {
    await this.saveOrder(order);
  }

  async listOrders(limit = 200) {
    return sortNewest(this.shards.flatMap((shard) => Array.from(shard.orders.values()))).slice(0, limit);
  }

  async saveAudit(event: AuditEvent) {
    const index = Math.abs(event.id.split("").reduce((sum, char) => sum + char.charCodeAt(0), 0)) % this.shardCount;
    const shard = this.shards[index];
    if (!shard) return;
    shard.audit.push(event);
    if (shard.audit.length > 2000) shard.audit.shift();
  }

  async listAudit(limit = 100) {
    return sortNewest(this.shards.flatMap((shard) => shard.audit)).slice(0, limit);
  }

  async stats() {
    return this.shards.map((shard, index) => ({
      shardId: index + 1,
      mode: this.mode,
      orders: shard.orders.size,
      ticks: shard.ticks.length,
      events: shard.audit.length,
      instruments: Array.from(shard.instruments).sort()
    }));
  }
}

export class PostgresStore implements TradingStore {
  mode: "postgres" = "postgres";
  private pools: Pool[];

  constructor(private readonly urls: string[]) {
    this.pools = urls.map((connectionString) => new Pool({ connectionString, max: 12 }));
  }

  async init(instruments: Instrument[]) {
    await Promise.all(this.pools.map((pool) => this.createSchema(pool)));
    for (const instrument of instruments) {
      const pool = this.poolForToken(instrument.token);
      await pool.query(
        `insert into instruments(token, tradingsymbol, payload)
         values($1, $2, $3)
         on conflict(token) do update set tradingsymbol = excluded.tradingsymbol, payload = excluded.payload`,
        [instrument.token, instrument.tradingsymbol, instrument]
      );
    }
  }

  async close() {
    await Promise.all(this.pools.map((pool) => pool.end()));
  }

  async clear() {
    await Promise.all(
      this.pools.map((pool) =>
        pool.query("truncate table ticks, orders, audit_events restart identity cascade")
      )
    );
  }

  async saveTick(tick: MarketTick) {
    await this.poolForToken(tick.token).query(
      `insert into ticks(id, token, tradingsymbol, exchange, last_price, change_pct, volume, payload, created_at)
       values($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict(id) do nothing`,
      [
        tick.id,
        tick.token,
        tick.tradingsymbol,
        tick.exchange,
        tick.lastPrice,
        tick.changePct,
        tick.volume,
        tick,
        tick.exchangeTimestamp
      ]
    );
  }

  async listTicks(limit = 200) {
    const rows = await Promise.all(
      this.pools.map((pool) => pool.query("select payload from ticks order by created_at desc limit $1", [limit]))
    );
    return sortNewest(rows.flatMap((result) => result.rows.map((row) => row.payload as MarketTick))).slice(0, limit);
  }

  async saveOrder(order: Order) {
    await this.upsertOrder(order);
  }

  async updateOrder(order: Order) {
    await this.upsertOrder(order);
  }

  async listOrders(limit = 200) {
    const rows = await Promise.all(
      this.pools.map((pool) => pool.query("select payload from orders order by updated_at desc limit $1", [limit]))
    );
    return sortNewest(rows.flatMap((result) => result.rows.map((row) => row.payload as Order))).slice(0, limit);
  }

  async saveAudit(event: AuditEvent) {
    const pool = this.pools[Math.abs(event.id.charCodeAt(0)) % this.pools.length];
    await pool?.query(
      `insert into audit_events(id, type, message, payload, created_at)
       values($1, $2, $3, $4, $5)
       on conflict(id) do nothing`,
      [event.id, event.type, event.message, event.payload, event.createdAt]
    );
  }

  async listAudit(limit = 100) {
    const rows = await Promise.all(
      this.pools.map((pool) => pool.query("select * from audit_events order by created_at desc limit $1", [limit]))
    );
    return sortNewest(
      rows.flatMap((result) =>
        result.rows.map((row) => ({
          id: row.id as string,
          type: row.type as AuditEvent["type"],
          message: row.message as string,
          payload: row.payload as Record<string, unknown>,
          createdAt: new Date(row.created_at as Date).toISOString()
        }))
      )
    ).slice(0, limit);
  }

  async stats() {
    const stats = await Promise.all(
      this.pools.map(async (pool, index) => {
        const [orders, ticks, events, instruments] = await Promise.all([
          pool.query("select count(*)::int as count from orders"),
          pool.query("select count(*)::int as count from ticks"),
          pool.query("select count(*)::int as count from audit_events"),
          pool.query("select tradingsymbol from instruments order by tradingsymbol")
        ]);

        return {
          shardId: index + 1,
          mode: this.mode,
          orders: orders.rows[0]?.count ?? 0,
          ticks: ticks.rows[0]?.count ?? 0,
          events: events.rows[0]?.count ?? 0,
          instruments: instruments.rows.map((row) => String(row.tradingsymbol))
        };
      })
    );
    return stats;
  }

  private poolForToken(token: number) {
    const pool = this.pools[shardForToken(token, this.pools.length)];
    if (!pool) throw new Error("No PostgreSQL shard configured");
    return pool;
  }

  private async upsertOrder(order: Order) {
    await this.poolForToken(order.token).query(
      `insert into orders(
        order_id, token, tradingsymbol, exchange, transaction_type, order_type, product, validity,
        quantity, price, trigger_price, status, average_price, filled_quantity, pending_quantity,
        rejection_reason, payload, created_at, updated_at
       )
       values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19)
       on conflict(order_id) do update set
        status = excluded.status,
        average_price = excluded.average_price,
        filled_quantity = excluded.filled_quantity,
        pending_quantity = excluded.pending_quantity,
        rejection_reason = excluded.rejection_reason,
        payload = excluded.payload,
        updated_at = excluded.updated_at`,
      [
        order.orderId,
        order.token,
        order.tradingsymbol,
        order.exchange,
        order.transactionType,
        order.orderType,
        order.product,
        order.validity,
        order.quantity,
        order.price ?? null,
        order.triggerPrice ?? null,
        order.status,
        order.averagePrice,
        order.filledQuantity,
        order.pendingQuantity,
        order.rejectionReason ?? null,
        order,
        order.createdAt,
        order.updatedAt
      ]
    );
  }

  private async createSchema(pool: Pool) {
    await pool.query(`
      create table if not exists instruments (
        token integer primary key,
        tradingsymbol text not null,
        payload jsonb not null
      );

      create table if not exists ticks (
        id text primary key,
        token integer not null,
        tradingsymbol text not null,
        exchange text not null,
        last_price numeric(14, 4) not null,
        change_pct numeric(10, 4) not null,
        volume bigint not null,
        payload jsonb not null,
        created_at timestamptz not null
      );

      create index if not exists idx_ticks_token_created_at on ticks(token, created_at desc);

      create table if not exists orders (
        order_id text primary key,
        token integer not null,
        tradingsymbol text not null,
        exchange text not null,
        transaction_type text not null,
        order_type text not null,
        product text not null,
        validity text not null,
        quantity integer not null,
        price numeric(14, 4),
        trigger_price numeric(14, 4),
        status text not null,
        average_price numeric(14, 4) not null,
        filled_quantity integer not null,
        pending_quantity integer not null,
        rejection_reason text,
        payload jsonb not null,
        created_at timestamptz not null,
        updated_at timestamptz not null
      );

      create index if not exists idx_orders_token_updated_at on orders(token, updated_at desc);
      create index if not exists idx_orders_status on orders(status);

      create table if not exists audit_events (
        id text primary key,
        type text not null,
        message text not null,
        payload jsonb not null,
        created_at timestamptz not null
      );

      create index if not exists idx_audit_created_at on audit_events(created_at desc);
    `);
  }
}

export const createStore = async (urls: string[], requireInfra: boolean, instruments: Instrument[]) => {
  if (urls.length >= 2) {
    const store = new PostgresStore(urls);
    try {
      await store.init(instruments);
      return store;
    } catch (error) {
      await store.close().catch(() => undefined);
      if (requireInfra) throw error;
    }
  }

  const store = new MemoryStore(2);
  await store.init(instruments);
  return store;
};
