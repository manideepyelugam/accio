import request from "supertest";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryStore } from "../src/db/memoryStore.js";
import { DEMO_MATCH_ID, seedInitialData } from "../src/db/seed.js";
import { MatchEventBus } from "../src/events.js";
import { BallSimulator } from "../src/simulator/ballSimulator.js";
import type { LlmClient } from "../src/ai/llmClient.js";

async function createAiTestHarness(llmClient?: LlmClient, oversLimit = 1) {
  const config = loadConfig({
    NODE_ENV: "test",
    DB_DRIVER: "memory",
    JWT_SECRET: "test-jwt-secret-123456",
    ADMIN_EMAIL: "admin@test.local",
    ADMIN_PASSWORD: "AdminPassword123!",
    ENABLE_DEMO_SIMULATOR: "false",
    DEMO_OVERS_LIMIT: String(oversLimit),
    GEMINI_API_KEY: "",
  });
  const store = new MemoryStore();
  await store.init();
  await seedInitialData(store, config);

  const eventBus = new MatchEventBus();
  // Always 4 runs (0.80 falls into 4s range in matchData.ts)
  const simulator = new BallSimulator(store, eventBus, () => 0.8);
  const { app } = createApp({ config, store, eventBus, simulator, llmClient });

  const admin = await request(app)
    .post("/api/auth/login")
    .send({ email: "admin@test.local", password: "AdminPassword123!" });

  return { app, store, eventBus, adminToken: admin.body.token as string };
}

describe("Grounded AI commentary, Ask the match, and innings summary (M6 & G2)", () => {
  it("generates commentary asynchronously without blocking the ball feed", async () => {
    const slowLlm: LlmClient = {
      enabled: true,
      generate: async () => {
        await new Promise((r) => setTimeout(r, 40));
        return "FOUR! Driven firmly past cover for 4 runs.";
      },
    };
    const { app, eventBus, adminToken } = await createAiTestHarness(slowLlm);

    let commentaryMsg: { seq: number; commentary: string } | null = null;
    eventBus.onCommentary((ev) => {
      commentaryMsg = { seq: ev.seq, commentary: ev.commentary };
    });

    const start = Date.now();
    const res = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "step", count: 1 });
    expect(res.status).toBe(200);
    // The ball emission itself returned fast without waiting for slow commentary.
    expect(Date.now() - start).toBeLessThan(150);

    await new Promise((r) => setTimeout(r, 90));
    expect(commentaryMsg).toEqual({
      seq: 1,
      commentary: "FOUR! Driven firmly past cover for 4 runs.",
    });
  });

  it("answers from stored data, refuses unanswerable questions, and rejects hallucinated numbers", async () => {
    // Mock LLM deliberately tries to hallucinate "999 runs"
    const hallucinatingLlm: LlmClient = {
      enabled: true,
      generate: async () => "Rohit Sharma has scored 999 runs so far!",
    };
    const { app, adminToken } = await createAiTestHarness(hallucinatingLlm);

    await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "step", count: 3 });

    // Top scorer question: guardrail MUST reject "999" and fall back to verified stats (12 runs).
    const askRes = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/ask`)
      .send({ question: "Who is the top scorer?" });
    expect(askRes.status).toBe(200);
    expect(askRes.body.answer).not.toContain("999");
    expect(askRes.body.answer).toContain("12 runs");

    // Unanswerable question MUST be refused clearly.
    const refused = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/ask`)
      .send({ question: "What is the weather forecast at the stadium?" });
    expect(refused.status).toBe(200);
    expect(refused.body.answer.toLowerCase()).toContain("only answer questions");
  });

  it("generates a 3-highlight AI innings summary when an innings ends (G2)", async () => {
    const { app, eventBus, adminToken } = await createAiTestHarness(undefined, 1);

    let summaryCount = 0;
    eventBus.onInningsSummary(() => {
      summaryCount += 1;
    });

    // Complete 1-over innings 1 (6 legal balls of 4 runs = 24/0)
    await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "step", count: 6 });

    await new Promise((r) => setTimeout(r, 40));

    expect(summaryCount).toBe(1);
    const sumRes = await request(app).get(`/api/matches/${DEMO_MATCH_ID}/summary`);
    expect(sumRes.status).toBe(200);
    expect(sumRes.body.summaries).toHaveLength(1);
    expect(sumRes.body.summaries[0].innings).toBe(1);
    expect(sumRes.body.summaries[0].highlights).toHaveLength(3);
    expect(sumRes.body.summaries[0].highlights[0]).toContain("24/0");
  });
});
