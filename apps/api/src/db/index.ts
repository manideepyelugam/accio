import type { AppConfig } from "../config.js";
import { MemoryStore } from "./memoryStore.js";
import { PostgresStore } from "./postgresStore.js";
import type { Store } from "./store.js";

export type {
  Store,
  UserRecord,
  CreateUserInput,
  UpsertMatchInput,
  AppendBallInput,
  CreatePredictionInput,
  CreateChatMessageInput,
} from "./store.js";
export { DuplicateEmailError, DuplicatePredictionError } from "./store.js";

export function createStore(config: AppConfig): Store {
  if (config.resolvedDbDriver === "postgres") {
    if (!config.DATABASE_URL) {
      throw new Error("DATABASE_URL is required when DB_DRIVER=postgres");
    }
    return new PostgresStore(config.DATABASE_URL);
  }
  return new MemoryStore();
}
