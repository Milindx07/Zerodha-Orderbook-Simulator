import { buildApp } from "./app.js";
import { getConfig } from "./config.js";

const config = getConfig();
const tradingApp = await buildApp({ autoStart: true, config });

const shutdown = async () => {
  await tradingApp.close();
  process.exit(0);
};

process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

try {
  await tradingApp.app.listen({ port: config.port, host: "0.0.0.0" });
} catch (error) {
  tradingApp.app.log.error(error);
  await tradingApp.close();
  process.exit(1);
}
