import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
  Activity,
  CheckCircle2,
  Database,
  Pause,
  RefreshCw,
  RotateCcw,
  Send,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Tag,
  SquarePen,
  TrendingDown,
  TrendingUp,
  Wifi,
  X,
  Zap
} from "lucide-react";
import {
  AuditEvent,
  BootstrapPayload,
  EngineStatus,
  formatMoney,
  Instrument,
  MarketTick,
  Order,
  OrderRequest,
  OrderType,
  ProductType,
  SystemStatus,
  TransactionType,
  Validity,
  WsEnvelope
} from "@orderbook/shared";
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { api, WS_BASE } from "./api";

interface PricePoint {
  sequence: number;
  time: string;
  price: number;
}

interface OrderDraft {
  transactionType: TransactionType;
  orderType: OrderType;
  product: ProductType;
  validity: Validity;
  validityTtl: number;
  quantity: number;
  price: string;
  triggerPrice: string;
  tag: string;
}

type StatusSection = "backend" | "ws" | "events" | "storage";

interface StatusDetail {
  section: StatusSection;
  title: string;
  rows: Array<{ label: string; value: string; tone?: "neutral" | "good" | "bad" | "warn" }>;
}

const initialDraft: OrderDraft = {
  transactionType: "BUY",
  orderType: "LIMIT",
  product: "MIS",
  validity: "DAY",
  validityTtl: 5,
  quantity: 1,
  price: "",
  triggerPrice: "",
  tag: "desk"
};

const marketStatuses = new Set(["OPEN", "TRIGGER PENDING", "PARTIAL"]);

const timeLabel = (date: string) =>
  new Intl.DateTimeFormat("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit"
  }).format(new Date(date));

const statusTone = (status: string) => {
  if (["COMPLETE"].includes(status)) return "good";
  if (["REJECTED", "CANCELLED"].includes(status)) return "bad";
  if (["OPEN", "TRIGGER PENDING", "PARTIAL"].includes(status)) return "warn";
  return "neutral";
};

const uptimeLabel = (seconds: number) => {
  const minutes = Math.floor(seconds / 60);
  const remainingSeconds = Math.floor(seconds % 60);
  return minutes > 0 ? `${minutes}m ${remainingSeconds}s` : `${remainingSeconds}s`;
};

const buildStatusDetail = (section: StatusSection, status: SystemStatus, connection: { market: boolean; orders: boolean }): StatusDetail => {
  if (section === "backend") {
    return {
      section,
      title: "Backend Status",
      rows: [
        { label: "Service", value: status.backend.service, tone: "good" },
        { label: "Health", value: status.backend.ok ? "OK" : "Down", tone: status.backend.ok ? "good" : "bad" },
        { label: "Uptime", value: uptimeLabel(status.backend.uptime) },
        { label: "Engine", value: status.engine.running ? "Streaming" : "Paused", tone: status.engine.running ? "good" : "warn" }
      ]
    };
  }

  if (section === "ws") {
    const live = connection.market && connection.orders;
    return {
      section,
      title: "WebSocket Status",
      rows: [
        { label: "Browser feed", value: live ? "Connected" : "Disconnected", tone: live ? "good" : "bad" },
        { label: "Backend clients", value: String(status.websocket.totalClients) },
        { label: "Market sockets", value: String(status.websocket.marketClients) },
        { label: "Order sockets", value: String(status.websocket.orderClients) }
      ]
    };
  }

  if (section === "events") {
    return {
      section,
      title: "Event Bus Status",
      rows: [
        { label: "Mode", value: status.eventBus.label, tone: status.eventBus.mode === "kafka" ? "good" : "warn" },
        { label: "Backend", value: status.eventBus.mode === "kafka" ? "Kafka producer" : "In-memory fallback" },
        { label: "Topics", value: status.eventBus.topicHint }
      ]
    };
  }

  return {
    section,
    title: "Storage Status",
    rows: [
      { label: "Mode", value: status.storage.label, tone: status.storage.mode === "postgres" ? "good" : "warn" },
      { label: "Backend", value: status.storage.mode === "postgres" ? "PostgreSQL shards" : "In-memory fallback" },
      { label: "Shards", value: status.storage.shards.map((shard) => `${shard.shardId}:${shard.instruments.length}`).join("  ") },
      { label: "Rows", value: `${status.storage.shards.reduce((sum, shard) => sum + shard.orders, 0)} orders / ${status.storage.shards.reduce((sum, shard) => sum + shard.ticks, 0)} ticks` }
    ]
  };
};

export function App() {
  const [instruments, setInstruments] = useState<Instrument[]>([]);
  const [ticks, setTicks] = useState<Map<number, MarketTick>>(new Map());
  const [history, setHistory] = useState<Record<number, PricePoint[]>>({});
  const [orders, setOrders] = useState<Order[]>([]);
  const [positions, setPositions] = useState<BootstrapPayload["positions"]>([]);
  const [portfolio, setPortfolio] = useState<BootstrapPayload["portfolio"] | null>(null);
  const [engine, setEngine] = useState<EngineStatus | null>(null);
  const [systemStatus, setSystemStatus] = useState<SystemStatus | null>(null);
  const [statusDetail, setStatusDetail] = useState<StatusDetail | null>(null);
  const [shards, setShards] = useState<BootstrapPayload["shards"]>([]);
  const [audit, setAudit] = useState<AuditEvent[]>([]);
  const [selectedToken, setSelectedToken] = useState<number | null>(null);
  const [draft, setDraft] = useState<OrderDraft>(initialDraft);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState("Connecting");
  const [connection, setConnection] = useState({ market: false, orders: false });
  const marketSocket = useRef<WebSocket | null>(null);
  const orderSocket = useRef<WebSocket | null>(null);

  const tickList = useMemo(
    () => Array.from(ticks.values()).sort((left, right) => left.tradingsymbol.localeCompare(right.tradingsymbol)),
    [ticks]
  );
  const selectedTick = selectedToken ? ticks.get(selectedToken) ?? tickList[0] : tickList[0];
  const selectedInstrument = instruments.find((instrument) => instrument.token === selectedTick?.token) ?? instruments[0];
  const chartData = selectedTick ? history[selectedTick.token] ?? [] : [];
  const openOrders = orders.filter((order) => marketStatuses.has(order.status));
  const capabilities = systemStatus?.orderCapabilities ?? {
    orderTypes: ["MARKET", "LIMIT", "SL", "SL-M"] as OrderType[],
    products: ["CNC", "MIS", "NRML"] as ProductType[],
    validity: ["DAY", "IOC", "TTL"] as Validity[],
    ttlRangeMinutes: { min: 1, max: 999, defaultValue: 5 },
    triggerOrderTypes: ["SL", "SL-M"] as OrderType[],
    tagPresets: ["intraday", "delivery", "hedge", "scalp", "basket", "api"],
    tagMaxLength: 20
  };
  const triggerEnabled = capabilities.triggerOrderTypes.includes(draft.orderType);

  const setTickSnapshot = (snapshot: MarketTick[]) => {
    setTicks(new Map(snapshot.map((tick) => [tick.token, tick])));
    setHistory((current) => {
      const next = { ...current };
      for (const tick of snapshot) {
        next[tick.token] = [{ sequence: tick.sequence, time: timeLabel(tick.exchangeTimestamp), price: tick.lastPrice }];
      }
      return next;
    });
  };

  const upsertTick = (tick: MarketTick) => {
    setTicks((current) => {
      const next = new Map(current);
      next.set(tick.token, tick);
      return next;
    });
    setHistory((current) => {
      const points = current[tick.token] ?? [];
      return {
        ...current,
        [tick.token]: [
          ...points.slice(-80),
          { sequence: tick.sequence, time: timeLabel(tick.exchangeTimestamp), price: tick.lastPrice }
        ]
      };
    });
  };

  const upsertOrder = (order: Order) => {
    setOrders((current) => [order, ...current.filter((item) => item.orderId !== order.orderId)].slice(0, 200));
  };

  const loadBootstrap = async () => {
    setBusy("refresh");
    try {
      const [data, status] = await Promise.all([api.bootstrap(), api.systemStatus()]);
      setInstruments(data.instruments);
      setTickSnapshot(data.ticks);
      setOrders(data.orders);
      setPositions(data.positions);
      setPortfolio(data.portfolio);
      setEngine(status.engine);
      setSystemStatus(status);
      setShards(status.storage.shards);
      setAudit(data.audit);
      setSelectedToken((current) => current ?? data.instruments[0]?.token ?? null);
      setNotice("Ready");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Bootstrap failed");
    } finally {
      setBusy(null);
    }
  };

  const refreshAccount = async () => {
    const [nextPositions, nextPortfolio, nextShards, nextAudit, nextStatus] = await Promise.all([
      api.positions(),
      api.portfolio(),
      api.shards(),
      api.audit(),
      api.systemStatus()
    ]);
    setPositions(nextPositions);
    setPortfolio(nextPortfolio);
    setShards(nextStatus.storage.shards.length ? nextStatus.storage.shards : nextShards);
    setAudit(nextAudit);
    setEngine(nextStatus.engine);
    setSystemStatus(nextStatus);
  };

  useEffect(() => {
    void loadBootstrap();
  }, []);

  useEffect(() => {
    const market = new WebSocket(`${WS_BASE}/ws/market`);
    const ordersFeed = new WebSocket(`${WS_BASE}/ws/orders`);
    marketSocket.current = market;
    orderSocket.current = ordersFeed;

    market.onopen = () => setConnection((current) => ({ ...current, market: true }));
    market.onclose = () => setConnection((current) => ({ ...current, market: false }));
    market.onmessage = (message) => {
      const envelope = JSON.parse(message.data) as WsEnvelope;
      if (envelope.event === "snapshot" && Array.isArray(envelope.data)) {
        setTickSnapshot(envelope.data as MarketTick[]);
      }
      if (envelope.event === "tick") {
        upsertTick(envelope.data as MarketTick);
      }
    };

    ordersFeed.onopen = () => setConnection((current) => ({ ...current, orders: true }));
    ordersFeed.onclose = () => setConnection((current) => ({ ...current, orders: false }));
    ordersFeed.onmessage = (message) => {
      const envelope = JSON.parse(message.data) as WsEnvelope;
      if (envelope.event === "order") {
        upsertOrder(envelope.data as Order);
        void refreshAccount();
      }
      if (envelope.event === "audit") {
        setAudit((current) => [envelope.data as AuditEvent, ...current].slice(0, 80));
      }
    };

    return () => {
      market.close();
      ordersFeed.close();
    };
  }, []);

  const runCommand = async (label: string, action: () => Promise<EngineStatus>) => {
    setBusy(label);
    try {
      const status = await action();
      setEngine(status);
      setNotice(label);
      await refreshAccount();
    } catch (error) {
      setNotice(error instanceof Error ? error.message : `${label} failed`);
    } finally {
      setBusy(null);
    }
  };

  const inspectSystem = async (section: StatusSection) => {
    setBusy(`status-${section}`);
    try {
      const status = await api.systemStatus();
      setSystemStatus(status);
      setEngine(status.engine);
      setShards(status.storage.shards);
      setStatusDetail(buildStatusDetail(section, status, connection));
      setNotice(`${section.toUpperCase()} returned by backend`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Status check failed");
    } finally {
      setBusy(null);
    }
  };

  const resetAll = async () => {
    setBusy("reset");
    try {
      const data = await api.reset();
      const status = await api.systemStatus();
      setInstruments(data.instruments);
      setTickSnapshot(data.ticks);
      setOrders([]);
      setPositions([]);
      setPortfolio({
        equity: 1500000,
        usedMargin: 0,
        availableMargin: 1500000,
        realizedPnl: 0,
        unrealizedPnl: 0,
        ordersToday: 0
      });
      setEngine(status.engine);
      setSystemStatus(status);
      setShards(status.storage.shards.length ? status.storage.shards : data.shards);
      setAudit([]);
      setStatusDetail(null);
      setNotice("Reset complete");
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Reset failed");
    } finally {
      setBusy(null);
    }
  };

  const selectInstrument = (token: number) => {
    setSelectedToken(token);
    const tick = ticks.get(token);
    if (tick) setDraft((current) => ({ ...current, price: tick.lastPrice.toFixed(2) }));
  };

  const chooseOrderType = (orderType: OrderType) => {
    setDraft((current) => {
      const next: OrderDraft = { ...current, orderType };
      if (orderType === "MARKET" || orderType === "SL-M") next.price = "";
      if (["SL", "SL-M"].includes(orderType) && selectedTick && !next.triggerPrice) {
        next.triggerPrice = selectedTick.lastPrice.toFixed(2);
      }
      return next;
    });
  };

  const fillTriggerFromMarket = () => {
    if (!selectedTick) return;
    setDraft((current) => ({ ...current, triggerPrice: selectedTick.lastPrice.toFixed(2) }));
  };

  const applyTag = (tagValue: string) => {
    setDraft((current) => ({ ...current, tag: tagValue.slice(0, systemStatus?.orderCapabilities.tagMaxLength ?? 20) }));
  };

  const submitOrder = async () => {
    if (!selectedInstrument || !selectedTick) return;
    setBusy("order");
    try {
      const payload: OrderRequest = {
        token: selectedInstrument.token,
        tradingsymbol: selectedInstrument.tradingsymbol,
        exchange: selectedInstrument.exchange,
        transactionType: draft.transactionType,
        orderType: draft.orderType,
        product: draft.product,
        validity: draft.validity,
        validityTtl: draft.validity === "TTL" ? Number(draft.validityTtl) : undefined,
        quantity: Number(draft.quantity),
        tag: draft.tag || undefined
      };
      if (["LIMIT", "SL"].includes(draft.orderType) && draft.price) payload.price = Number(draft.price);
      if (["SL", "SL-M"].includes(draft.orderType) && draft.triggerPrice) {
        payload.triggerPrice = Number(draft.triggerPrice);
      }
      const order = await api.placeOrder(payload);
      upsertOrder(order);
      await refreshAccount();
      setNotice(`${order.orderId} ${order.status}`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Order failed");
    } finally {
      setBusy(null);
    }
  };

  const cancelOrder = async (orderId: string) => {
    setBusy(orderId);
    try {
      const order = await api.cancelOrder(orderId);
      upsertOrder(order);
      await refreshAccount();
      setNotice(`${orderId} cancelled`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Cancel failed");
    } finally {
      setBusy(null);
    }
  };

  const improveOrder = async (order: Order) => {
    const tick = ticks.get(order.token);
    if (!tick) return;
    const price =
      order.transactionType === "BUY"
        ? tick.depth.sell[0]?.price ?? tick.lastPrice
        : tick.depth.buy[0]?.price ?? tick.lastPrice;
    setBusy(`modify-${order.orderId}`);
    try {
      const updated = await api.modifyOrder(order.orderId, { price, orderType: "LIMIT" });
      upsertOrder(updated);
      await refreshAccount();
      setNotice(`${order.orderId} modified`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : "Modify failed");
    } finally {
      setBusy(null);
    }
  };

  return (
    <main className="shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark">Z</div>
          <div>
            <p>Electronic Trading</p>
            <h1>Zerodha Orderbook Simulator</h1>
          </div>
        </div>
        <div className="top-actions">
          <StatusButton tone={systemStatus?.backend.ok ? "good" : "warn"} onClick={() => inspectSystem("backend")}>
            <Server size={15} />
            Backend {systemStatus?.backend.ok ? "OK" : "Checking"}
          </StatusButton>
          <StatusButton tone={connection.market && connection.orders ? "good" : "warn"} onClick={() => inspectSystem("ws")}>
            <RadioDot active={connection.market && connection.orders} />
            WS {connection.market && connection.orders ? "Live" : "Offline"}
          </StatusButton>
          <StatusButton tone={engine?.kafkaMode === "kafka" ? "good" : "warn"} onClick={() => inspectSystem("events")}>
            <Activity size={15} />
            Events {systemStatus?.eventBus.label ?? (engine?.kafkaMode === "kafka" ? "Kafka" : "Memory")}
          </StatusButton>
          <StatusButton tone={engine?.databaseMode === "postgres" ? "good" : "warn"} onClick={() => inspectSystem("storage")}>
            <Database size={15} />
            Storage {systemStatus?.storage.label ?? (engine?.databaseMode === "postgres" ? "Postgres" : "Memory")}
          </StatusButton>
          <button className="icon-button" onClick={loadBootstrap} disabled={busy === "refresh"} title="Refresh">
            <RefreshCw size={17} />
          </button>
        </div>
      </header>

      {statusDetail && (
        <section className="status-detail">
          <div className="status-detail-title">
            <SlidersHorizontal size={16} />
            <strong>{statusDetail.title}</strong>
          </div>
          <div className="status-detail-grid">
            {statusDetail.rows.map((row) => (
              <Metric key={`${statusDetail.section}-${row.label}`} label={row.label} value={row.value} tone={row.tone ?? "neutral"} />
            ))}
          </div>
        </section>
      )}

      <section className="command-bar">
        <Metric label="Equity" value={portfolio ? formatMoney(portfolio.equity) : "-"} />
        <Metric label="Available" value={portfolio ? formatMoney(portfolio.availableMargin) : "-"} />
        <Metric
          label="Unrealized"
          value={portfolio ? formatMoney(portfolio.unrealizedPnl) : "-"}
          tone={portfolio?.unrealizedPnl !== undefined && portfolio.unrealizedPnl >= 0 ? "good" : "bad"}
        />
        <Metric label="Latency" value={`${engine?.averageLatencyMs ?? 0} ms`} />
        <Metric label="Ticks" value={String(engine?.ticksProcessed ?? 0)} />
        <div className="sim-actions">
          <button onClick={() => runCommand("Started", api.start)} disabled={busy !== null}>
            <CheckCircle2 size={16} />
            Start
          </button>
          <button onClick={() => runCommand("Paused", api.stop)} disabled={busy !== null}>
            <Pause size={16} />
            Pause
          </button>
          <button onClick={() => runCommand("Burst", () => api.burst(100))} disabled={busy !== null}>
            <Zap size={16} />
            Burst
          </button>
          <button className="subtle" onClick={resetAll} disabled={busy !== null}>
            <RotateCcw size={16} />
            Reset
          </button>
        </div>
      </section>

      <section className="workspace">
        <aside className="panel watchlist">
          <PanelTitle icon={<Activity size={17} />} title="Watchlist" meta={notice} />
          <div className="watch-rows">
            {tickList.map((tick) => (
              <button
                key={tick.token}
                className={`watch-row ${selectedTick?.token === tick.token ? "active" : ""}`}
                onClick={() => selectInstrument(tick.token)}
              >
                <span>
                  <strong>{tick.tradingsymbol}</strong>
                  <small>{tick.exchange}</small>
                </span>
                <span className="price-block">
                  <strong>{tick.lastPrice.toFixed(2)}</strong>
                  <small className={tick.changePct >= 0 ? "up" : "down"}>{tick.changePct.toFixed(2)}%</small>
                </span>
              </button>
            ))}
          </div>
        </aside>

        <section className="panel market-panel">
          <PanelTitle
            icon={selectedTick && selectedTick.changePct >= 0 ? <TrendingUp size={17} /> : <TrendingDown size={17} />}
            title={selectedTick?.tradingsymbol ?? "Market"}
            meta={selectedTick ? timeLabel(selectedTick.exchangeTimestamp) : "-"}
          />
          <div className="quote-strip">
            <Metric label="LTP" value={selectedTick ? selectedTick.lastPrice.toFixed(2) : "-"} />
            <Metric label="High" value={selectedTick ? selectedTick.high.toFixed(2) : "-"} />
            <Metric label="Low" value={selectedTick ? selectedTick.low.toFixed(2) : "-"} />
            <Metric label="Volume" value={selectedTick ? selectedTick.volume.toLocaleString("en-IN") : "-"} />
          </div>
          <div className="chart-wrap">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData}>
                <defs>
                  <linearGradient id="priceArea" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#23c483" stopOpacity={0.55} />
                    <stop offset="95%" stopColor="#23c483" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="time" hide />
                <YAxis domain={["dataMin", "dataMax"]} hide />
                <Tooltip
                  contentStyle={{ background: "#111318", border: "1px solid #2c323a", borderRadius: 6 }}
                  labelStyle={{ color: "#f8fafc" }}
                />
                <Area type="monotone" dataKey="price" stroke="#23c483" strokeWidth={2} fill="url(#priceArea)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
          <DepthLadder tick={selectedTick} />
        </section>

        <aside className="panel ticket">
          <PanelTitle icon={<Send size={17} />} title="Order Ticket" meta={draft.transactionType} />
          <div className="segmented">
            <button
              className={draft.transactionType === "BUY" ? "buy selected" : "buy"}
              onClick={() => setDraft((current) => ({ ...current, transactionType: "BUY" }))}
            >
              Buy
            </button>
            <button
              className={draft.transactionType === "SELL" ? "sell selected" : "sell"}
              onClick={() => setDraft((current) => ({ ...current, transactionType: "SELL" }))}
            >
              Sell
            </button>
          </div>
          <label>
            Symbol
            <select value={selectedToken ?? ""} onChange={(event) => selectInstrument(Number(event.target.value))}>
              {instruments.map((instrument) => (
                <option value={instrument.token} key={instrument.token}>
                  {instrument.tradingsymbol}
                </option>
              ))}
            </select>
          </label>
          <div className="form-grid">
            <label>
              Type
              <select value={draft.orderType} onChange={(event) => chooseOrderType(event.target.value as OrderType)}>
                {capabilities.orderTypes.map((orderType) => (
                  <option key={orderType}>{orderType}</option>
                ))}
              </select>
            </label>
            <label>
              Product
              <select value={draft.product} onChange={(event) => setDraft((current) => ({ ...current, product: event.target.value as ProductType }))}>
                {capabilities.products.map((product) => (
                  <option key={product}>{product}</option>
                ))}
              </select>
            </label>
            <label>
              Qty
              <input type="number" min="1" value={draft.quantity} onChange={(event) => setDraft((current) => ({ ...current, quantity: Number(event.target.value) }))} />
            </label>
            <label>
              Validity
              <select value={draft.validity} onChange={(event) => setDraft((current) => ({ ...current, validity: event.target.value as Validity }))}>
                {capabilities.validity.map((validity) => (
                  <option key={validity}>{validity}</option>
                ))}
              </select>
            </label>
            {draft.validity === "TTL" && (
              <label>
                TTL min
                <input
                  type="number"
                  min={capabilities.ttlRangeMinutes.min}
                  max={capabilities.ttlRangeMinutes.max}
                  value={draft.validityTtl}
                  onChange={(event) => setDraft((current) => ({ ...current, validityTtl: Number(event.target.value) }))}
                />
              </label>
            )}
            <label>
              Price
              <input
                type="number"
                min="0"
                step="0.05"
                disabled={!["LIMIT", "SL"].includes(draft.orderType)}
                value={draft.price}
                onChange={(event) => setDraft((current) => ({ ...current, price: event.target.value }))}
              />
            </label>
            <label className="field-with-action">
              <span>
                Trigger
                <button type="button" onClick={fillTriggerFromMarket} disabled={!triggerEnabled || !selectedTick}>
                  LTP
                </button>
              </span>
              <input
                type="number"
                min="0"
                step="0.05"
                disabled={!triggerEnabled}
                value={draft.triggerPrice}
                onChange={(event) => setDraft((current) => ({ ...current, triggerPrice: event.target.value }))}
              />
            </label>
          </div>
          <label>
            Tag
            <input
              list="tag-presets"
              value={draft.tag}
              maxLength={capabilities.tagMaxLength}
              onChange={(event) => setDraft((current) => ({ ...current, tag: event.target.value }))}
            />
            <datalist id="tag-presets">
              {capabilities.tagPresets.map((tagValue) => (
                <option value={tagValue} key={tagValue} />
              ))}
            </datalist>
          </label>
          <div className="tag-row">
            <Tag size={14} />
            {capabilities.tagPresets.slice(0, 4).map((tagValue) => (
              <button type="button" key={tagValue} onClick={() => applyTag(tagValue)}>
                {tagValue}
              </button>
            ))}
          </div>
          <button className={`submit ${draft.transactionType.toLowerCase()}`} onClick={submitOrder} disabled={busy !== null || !selectedTick}>
            <Send size={17} />
            Place {draft.transactionType}
          </button>
        </aside>
      </section>

      <section className="lower-grid">
        <section className="panel table-panel">
          <PanelTitle icon={<ShieldCheck size={17} />} title="Order Book" meta={`${openOrders.length} open`} />
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Time</th>
                  <th>Symbol</th>
                  <th>Side</th>
                  <th>Type</th>
                  <th>Qty</th>
                  <th>Price</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {orders.map((order) => (
                  <tr key={order.orderId}>
                    <td>{timeLabel(order.updatedAt)}</td>
                    <td>{order.tradingsymbol}</td>
                    <td className={order.transactionType === "BUY" ? "up" : "down"}>{order.transactionType}</td>
                    <td>{order.orderType}</td>
                    <td>{order.filledQuantity}/{order.quantity}</td>
                    <td>{order.averagePrice ? order.averagePrice.toFixed(2) : order.price?.toFixed(2) ?? "-"}</td>
                    <td><span className={`pill ${statusTone(order.status)}`}>{order.status}</span></td>
                    <td className="row-actions">
                      {marketStatuses.has(order.status) && (
                        <>
                          <button title="Improve" onClick={() => improveOrder(order)} disabled={busy !== null}>
                            <SquarePen size={15} />
                          </button>
                          <button title="Cancel" onClick={() => cancelOrder(order.orderId)} disabled={busy !== null}>
                            <X size={15} />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel table-panel">
          <PanelTitle icon={<TrendingUp size={17} />} title="Positions" meta={`${positions.length} live`} />
          <div className="table-scroll">
            <table>
              <thead>
                <tr>
                  <th>Symbol</th>
                  <th>Product</th>
                  <th>Qty</th>
                  <th>Avg</th>
                  <th>LTP</th>
                  <th>P&L</th>
                </tr>
              </thead>
              <tbody>
                {positions.map((position) => (
                  <tr key={`${position.token}-${position.product}`}>
                    <td>{position.tradingsymbol}</td>
                    <td>{position.product}</td>
                    <td>{position.quantity}</td>
                    <td>{position.averagePrice.toFixed(2)}</td>
                    <td>{position.lastPrice.toFixed(2)}</td>
                    <td className={position.pnl >= 0 ? "up" : "down"}>{formatMoney(position.pnl)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section className="panel telemetry">
          <PanelTitle icon={<Server size={17} />} title="Infrastructure" meta={engine?.running ? "running" : "paused"} />
          <div className="infra-grid">
            {shards.map((shard) => (
              <div className="shard" key={shard.shardId}>
                <div>
                  <strong>Shard {shard.shardId}</strong>
                  <span>{shard.mode}</span>
                </div>
                <p>{shard.instruments.join(", ")}</p>
                <div className="shard-metrics">
                  <small>{shard.orders} orders</small>
                  <small>{shard.ticks} ticks</small>
                  <small>{shard.events} events</small>
                </div>
              </div>
            ))}
          </div>
          <div className="audit">
            {audit.slice(0, 8).map((event) => (
              <div key={event.id}>
                <span>{timeLabel(event.createdAt)}</span>
                <strong>{event.type}</strong>
                <p>{event.message}</p>
              </div>
            ))}
          </div>
        </section>
      </section>
    </main>
  );
}

function PanelTitle({ icon, title, meta }: { icon: ReactNode; title: string; meta: string }) {
  return (
    <div className="panel-title">
      <span>{icon}</span>
      <h2>{title}</h2>
      <small>{meta}</small>
    </div>
  );
}

function Metric({ label, value, tone = "neutral" }: { label: string; value: string; tone?: "neutral" | "good" | "bad" | "warn" }) {
  return (
    <div className={`metric ${tone}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

function StatusButton({
  tone,
  children,
  onClick
}: {
  tone: "good" | "warn" | "bad" | "neutral";
  children: ReactNode;
  onClick: () => void;
}) {
  return (
    <button className={`status ${tone}`} onClick={onClick}>
      {children}
    </button>
  );
}

function RadioDot({ active }: { active: boolean }) {
  return <i className={`radio-dot ${active ? "active" : ""}`} />;
}

function DepthLadder({ tick }: { tick?: MarketTick }) {
  if (!tick) return <div className="depth empty">No market</div>;
  const maxQuantity = Math.max(...tick.depth.buy.map((level) => level.quantity), ...tick.depth.sell.map((level) => level.quantity));
  return (
    <div className="depth">
      <div className="depth-head">
        <span>Bid Qty</span>
        <span>Bid</span>
        <span>Ask</span>
        <span>Ask Qty</span>
      </div>
      {Array.from({ length: 5 }, (_, index) => {
        const bid = tick.depth.buy[index];
        const ask = tick.depth.sell[index];
        return (
          <div className="depth-row" key={index}>
            <span style={{ width: `${((bid?.quantity ?? 0) / maxQuantity) * 100}%` }} className="bar bid" />
            <span style={{ width: `${((ask?.quantity ?? 0) / maxQuantity) * 100}%` }} className="bar ask" />
            <strong>{bid?.quantity.toLocaleString("en-IN") ?? "-"}</strong>
            <b>{bid?.price.toFixed(2) ?? "-"}</b>
            <b>{ask?.price.toFixed(2) ?? "-"}</b>
            <strong>{ask?.quantity.toLocaleString("en-IN") ?? "-"}</strong>
          </div>
        );
      })}
    </div>
  );
}
