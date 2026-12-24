import { loadConfig } from "../config.js";
import { createStore } from "./index.js";

async function run(): Promise<void> {
  const config = loadConfig();
  if (config.resolvedDbDriver !== "postgres") {
    console.log("DB_DRIVER is not postgres; skipping SQL migrations.");
    return;
  }
  const store = createStore(config);
  await store.init();
  await store.close();
  console.log("Database migrations applied successfully.");
}

run().catch((err) => {
  console.error("Migration failed:", err);
  process.exit(1);
});
