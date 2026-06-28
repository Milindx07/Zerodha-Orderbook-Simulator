export type Exchange = "NSE" | "BSE";
export type TransactionType = "BUY" | "SELL";
export type OrderType = "MARKET" | "LIMIT" | "SL" | "SL-M";
export type ProductType = "CNC" | "MIS" | "NRML";
export type Validity = "DAY" | "IOC" | "TTL";
export type OrderStatus =
  | "OPEN"
  | "TRIGGER PENDING"
  | "COMPLETE"
  | "PARTIAL"
  | "CANCELLED"
  | "REJECTED";

export interface Instrument {
  token: number;
  tradingsymbol: string;
  name: string;
  exchange: Exchange;
  segment: "EQ" | "INDEX" | "FNO";
  lotSize: number;
  tickSize: number;
  lastPrice: number;
  dayOpen: number;
  referenceVolatility: number;
}

export interface DepthLevel {
  price: number;
  quantity: number;
  orders: number;
}

export interface MarketDepth {
  buy: DepthLevel[];
  sell: DepthLevel[];
}

export interface MarketTick {
  id: string;
  token: number;
  tradingsymbol: string;
  exchange: Exchange;
  lastPrice: number;
  changePct: number;
  volume: number;
  high: number;
  low: number;
  open: number;
  close: number;
  depth: MarketDepth;
  exchangeTimestamp: string;
  processedAtNs: string;
  sequence: number;
}

export interface OrderRequest {
  token: number;
  tradingsymbol: string;
  exchange: Exchange;
  transactionType: TransactionType;
  orderType: OrderType;
  product: ProductType;
  validity: Validity;
  validityTtl?: number;
  quantity: number;
  price?: number;
  triggerPrice?: number;
  disclosedQuantity?: number;
  tag?: string;
  clientId?: string;
}

export interface Order extends OrderRequest {
  orderId: string;
  status: OrderStatus;
  averagePrice: number;
  filledQuantity: number;
  pendingQuantity: number;
  rejectionReason?: string;
  createdAt: string;
  updatedAt: string;
  latencyMs: number;
}

export interface Position {
  token: number;
  tradingsymbol: string;
  exchange: Exchange;
  product: ProductType;
  quantity: number;
  averagePrice: number;
  lastPrice: number;
  pnl: number;
  dayChangePct: number;
}

export interface PortfolioSummary {
  equity: number;
  usedMargin: number;
  availableMargin: number;
  realizedPnl: number;
  unrealizedPnl: number;
  ordersToday: number;
}

export interface EngineStatus {
  running: boolean;
  ticksProcessed: number;
  ticksDropped: number;
  wsClients: number;
  kafkaMode: "kafka" | "memory";
  databaseMode: "postgres" | "memory";
  averageLatencyMs: number;
  lastTickAt?: string;
}

export interface SystemStatus {
  backend: {
    ok: boolean;
    service: string;
    uptime: number;
    timestamp: string;
  };
  websocket: {
    marketClients: number;
    orderClients: number;
    totalClients: number;
  };
  eventBus: {
    mode: "kafka" | "memory";
    label: "Kafka" | "Memory";
    topicHint: string;
  };
  storage: {
    mode: "postgres" | "memory";
    label: "PostgreSQL" | "Memory";
    shards: ShardStats[];
  };
  engine: EngineStatus;
  orderCapabilities: {
    orderTypes: OrderType[];
    products: ProductType[];
    validity: Validity[];
    ttlRangeMinutes: {
      min: number;
      max: number;
      defaultValue: number;
    };
    triggerOrderTypes: OrderType[];
    tagPresets: string[];
    tagMaxLength: number;
  };
}

export interface ShardStats {
  shardId: number;
  mode: "postgres" | "memory";
  orders: number;
  ticks: number;
  events: number;
  instruments: string[];
}

export interface AuditEvent {
  id: string;
  type: "TICK" | "ORDER" | "RISK" | "SYSTEM";
  message: string;
  payload: Record<string, unknown>;
  createdAt: string;
}

export interface BootstrapPayload {
  instruments: Instrument[];
  ticks: MarketTick[];
  orders: Order[];
  positions: Position[];
  portfolio: PortfolioSummary;
  engine: EngineStatus;
  shards: ShardStats[];
  audit: AuditEvent[];
}

export interface WsEnvelope<T = unknown> {
  channel: "market" | "orders" | "system";
  event: string;
  data: T;
}

export const formatMoney = (value: number) =>
  new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    maximumFractionDigits: 2
  }).format(value);

export const roundToTick = (value: number, tickSize = 0.05) =>
  Math.round(value / tickSize) * tickSize;
