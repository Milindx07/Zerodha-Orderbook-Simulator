import {
  AuditEvent,
  BootstrapPayload,
  EngineStatus,
  MarketTick,
  Order,
  OrderRequest,
  Position,
  PortfolioSummary,
  ShardStats,
  SystemStatus
} from "@orderbook/shared";

export const API_BASE = import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8080";
export const WS_BASE = API_BASE.replace(/^http/, "ws");

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${API_BASE}${path}`, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      ...(init?.headers ?? {})
    }
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(text || response.statusText);
  }

  return response.json() as Promise<T>;
}

export const api = {
  bootstrap: () => request<BootstrapPayload>("/api/bootstrap"),
  systemStatus: () => request<SystemStatus>("/api/system/status"),
  ticks: () => request<MarketTick[]>("/api/ticks"),
  orders: () => request<Order[]>("/api/orders"),
  positions: () => request<Position[]>("/api/positions"),
  portfolio: () => request<PortfolioSummary>("/api/portfolio"),
  audit: () => request<AuditEvent[]>("/api/audit"),
  shards: () => request<ShardStats[]>("/api/shards"),
  start: () => request<EngineStatus>("/api/simulation/start", { method: "POST", body: JSON.stringify({}) }),
  stop: () => request<EngineStatus>("/api/simulation/stop", { method: "POST", body: JSON.stringify({}) }),
  burst: (multiplier = 80) =>
    request<EngineStatus>("/api/simulation/burst", {
      method: "POST",
      body: JSON.stringify({ multiplier })
    }),
  reset: () =>
    request<Pick<BootstrapPayload, "instruments" | "ticks" | "engine" | "shards">>("/api/simulation/reset", {
      method: "POST",
      body: JSON.stringify({})
    }),
  placeOrder: (order: OrderRequest) =>
    request<Order>("/api/orders", {
      method: "POST",
      body: JSON.stringify(order)
    }),
  cancelOrder: (orderId: string) =>
    request<Order>(`/api/orders/${orderId}/cancel`, {
      method: "PATCH"
    }),
  modifyOrder: (orderId: string, patch: Partial<OrderRequest>) =>
    request<Order>(`/api/orders/${orderId}`, {
      method: "PATCH",
      body: JSON.stringify(patch)
    })
};
