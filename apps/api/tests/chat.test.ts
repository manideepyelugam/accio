import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryStore } from "../src/db/memoryStore.js";
import { DEMO_MATCH_ID, seedInitialData } from "../src/db/seed.js";
import { MatchEventBus } from "../src/events.js";
import type { LlmClient } from "../src/ai/llmClient.js";

describe("Fan chat, rate limiting, and AI moderation (M5)", () => {
  let app: ReturnType<typeof createApp>["app"];
  let fanToken: string;
  let eventBus: MatchEventBus;

  beforeEach(async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DB_DRIVER: "memory",
      JWT_SECRET: "test-jwt-secret-123456",
      ENABLE_DEMO_SIMULATOR: "false",
      CHAT_RATE_LIMIT_MAX: "5",
      CHAT_RATE_LIMIT_WINDOW_MS: "10000",
    });
    const store = new MemoryStore();
    await store.init();
    await seedInitialData(store, config);

    eventBus = new MatchEventBus();
    const mockLlm: LlmClient = {
      enabled: true,
      generate: async ({ prompt }) => {
        if (prompt.toLowerCase().includes("ai-flagged-abuse")) return "BLOCK";
        return "ALLOW";
      },
    };
    app = createApp({ config, store, eventBus, llmClient: mockLlm }).app;

    const fan = await request(app)
      .post("/api/auth/signup")
      .send({ email: "chatter@test.local", password: "password123", name: "Rohan" });
    fanToken = fan.body.token;
  });

  it("blocks abusive content with HTTP 422 before persisting or broadcasting", async () => {
    let emitted = 0;
    eventBus.onChat(() => {
      emitted += 1;
    });

    const localBlocked = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/chat`)
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "You are a total idiot!" });
    expect(localBlocked.status).toBe(422);

    const llmBlocked = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/chat`)
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "sneaky ai-flagged-abuse phrase" });
    expect(llmBlocked.status).toBe(422);

    expect(emitted).toBe(0);
    const history = await request(app).get(`/api/matches/${DEMO_MATCH_ID}/chat`);
    expect(history.body.messages).toHaveLength(0);
  });

  it("enforces 5 messages per 10 seconds with HTTP 429 and broadcasts valid messages", async () => {
    let emitted = 0;
    eventBus.onChat(() => {
      emitted += 1;
    });

    for (let i = 1; i <= 5; i += 1) {
      const res = await request(app)
        .post(`/api/matches/${DEMO_MATCH_ID}/chat`)
        .set("Authorization", `Bearer ${fanToken}`)
        .send({ text: `Go India! #${i}` });
      expect(res.status).toBe(201);
    }

    const sixth = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/chat`)
      .set("Authorization", `Bearer ${fanToken}`)
      .send({ text: "One too many!" });
    expect(sixth.status).toBe(429);
    expect(emitted).toBe(5);
  });
});
