import "dotenv/config";

export interface AppConfig {
  nodeEnv: string;
  port: number;
  corsOrigin: string;
  kafkaBrokers: string[];
  kafkaClientId: string;
  kafkaTopicTicks: string;
  kafkaTopicOrders: string;
  requireInfra: boolean;
  databaseUrls: string[];
  simulationIntervalMs: number;
  simulationBatchSize: number;
  maxWsBacklog: number;
}

const numberFrom = (value: string | undefined, fallback: number) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
};

const booleanFrom = (value: string | undefined, fallback = false) => {
  if (!value) return fallback;
  return ["true", "1", "yes", "on"].includes(value.toLowerCase());
};

export const getConfig = (env = process.env): AppConfig => ({
  nodeEnv: env.NODE_ENV ?? "development",
  port: numberFrom(env.API_PORT, 8080),
  corsOrigin: env.CORS_ORIGIN ?? "http://localhost:5173",
  kafkaBrokers: (env.KAFKA_BROKERS ?? "")
    .split(",")
    .map((broker) => broker.trim())
    .filter(Boolean),
  kafkaClientId: env.KAFKA_CLIENT_ID ?? "orderbook-simulator",
  kafkaTopicTicks: env.KAFKA_TOPIC_TICKS ?? "market.ticks",
  kafkaTopicOrders: env.KAFKA_TOPIC_ORDERS ?? "orders.events",
  requireInfra: booleanFrom(env.REQUIRE_INFRA, false),
  databaseUrls: [
    env.DATABASE_URL_SHARD_1,
    env.DATABASE_URL_SHARD_2
  ].filter((url): url is string => Boolean(url)),
  simulationIntervalMs: numberFrom(env.SIMULATION_INTERVAL_MS, 40),
  simulationBatchSize: numberFrom(env.SIMULATION_BATCH_SIZE, 12),
  maxWsBacklog: numberFrom(env.MAX_WS_BACKLOG, 5000)
});
