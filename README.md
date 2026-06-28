# Zerodha End-to-End Electronic Trading Orderbook Simulator

A deployable full-stack simulator for broker-style order management, live market streams, Kafka ingestion, and horizontally sharded PostgreSQL storage. The app is built as a premium trading workstation with real backend behavior behind each control.

## What It Covers

- Sub-millisecond timestamped market tick simulation over WebSockets with live depth, LTP, volume, and latency telemetry.
- Kafka-backed ingestion topics for market ticks and order events, with an in-memory fallback for local development.
- Two-shard PostgreSQL persistence with indexed tick, order, instrument, and audit-event tables.
- Node.js REST and WebSocket API for bootstrap, order placement, order modification, cancellation, portfolio, positions, shard stats, and simulation controls.
- High-concurrency unit/integration coverage for order placement, cancellation, burst simulation, and bootstrap reliability.
- React trading workstation with watchlist, chart, market depth, order ticket, order book, positions, infrastructure status, and audit stream.

## Stack

- Frontend: React, Vite, TypeScript, Recharts, lucide-react
- Backend: Node.js, Fastify, WebSocket, Zod, KafkaJS, pg
- Infrastructure: Apache Kafka-compatible broker, PostgreSQL shard 1, PostgreSQL shard 2, Docker Compose
- Tests: Vitest with Fastify injection

## Run Locally

```bash
npm install
npm run dev
```

Frontend: http://localhost:5173  
API: http://localhost:8080

## Run With Kafka And PostgreSQL

```bash
docker compose up --build
```

Frontend: http://localhost:5173  
API health: http://localhost:8080/health

## Verify

```bash
npm test
npm run build
```

## Resume Mapping

- Built an end-to-end trading orderbook simulator processing volatile market tickers via WebSocket streams.
- Architected a Kafka broker tier with a horizontally sharded PostgreSQL cluster and indexed records across shards.
- Built Node.js ingestion pipelines feeding simulation traffic into Kafka with backlog protection during burst loads.
- Implemented unit and integration tests across high-concurrency Node.js endpoints.

## Broker Workflow References

The simulator models order fields, market data streaming, and order lifecycle ideas from public Kite Connect documentation:

- https://kite.trade/docs/connect/v3/orders/
- https://kite.trade/docs/connect/v3/websocket/
- https://kite.trade/docs/connect/v3/portfolio/
