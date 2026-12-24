import crypto from "node:crypto";
import type { AppConfig } from "../config.js";
import { hashPassword } from "../auth/password.js";
import type { Store } from "./index.js";

export const DEMO_MATCH_ID = "demo";

export async function seedInitialData(
  store: Store,
  config: Pick<AppConfig, "ADMIN_EMAIL" | "ADMIN_PASSWORD" | "ADMIN_NAME" | "DEMO_OVERS_LIMIT">
): Promise<void> {
  await store.upsertMatch({
    id: DEMO_MATCH_ID,
    title: "India vs Australia · Live Demo T20",
    shortName: "IND vs AUS",
    teamA: "India",
    teamB: "Australia",
    oversLimit: config.DEMO_OVERS_LIMIT,
    status: "live",
    currentInnings: 1,
  });

  if (config.ADMIN_EMAIL && config.ADMIN_PASSWORD) {
    const existing = await store.findUserByEmail(config.ADMIN_EMAIL);
    if (!existing) {
      const passwordHash = await hashPassword(config.ADMIN_PASSWORD);
      await store.createUser({
        id: crypto.randomUUID(),
        email: config.ADMIN_EMAIL,
        passwordHash,
        name: config.ADMIN_NAME,
        role: "admin",
      });
    }
  }
}
