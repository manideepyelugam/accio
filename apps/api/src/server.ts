import http from "node:http";
import { loadConfig } from "./config.js";
import { createStore } from "./db/index.js";
import { DEMO_MATCH_ID, seedInitialData } from "./db/seed.js";
import { createApp } from "./app.js";
import { createMatchPubSub, WsHub } from "./ws/index.js";

async function main(): Promise<void> {
  const config = loadConfig();
  const store = createStore(config);
  await store.init();
  await seedInitialData(store, config);

  const { pubsub, driver: pubsubDriver } = await createMatchPubSub(config.REDIS_URL);
  const { app, eventBus, simulator } = createApp({ config, store });
  const server = http.createServer(app);
  const wsHub = new WsHub({ server, store, eventBus, pubsub });

  if (config.ENABLE_DEMO_SIMULATOR) {
    simulator.start(DEMO_MATCH_ID, config.SIMULATOR_INTERVAL_MS, true);
    console.log(
      `[sim] Demo match "${DEMO_MATCH_ID}" simulator started (${config.SIMULATOR_INTERVAL_MS}ms/ball, loopForever=true)`
    );
  }

  server.listen(config.PORT, () => {
    console.log(
      `[api] Krikbuzz Live API listening on http://localhost:${config.PORT} (db=${config.resolvedDbDriver}, pubsub=${pubsubDriver}, ws=/ws)`
    );
  });

  const shutdown = async () => {
    simulator.stopAll();
    await wsHub.close();
    await pubsub.close();
    server.close();
    await store.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((err) => {
  console.error("[api] Failed to start server:", err);
  process.exit(1);
});
