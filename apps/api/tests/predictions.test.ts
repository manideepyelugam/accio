import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { scorePrediction } from "@krikbuzz/shared";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryStore } from "../src/db/memoryStore.js";
import { DEMO_MATCH_ID, seedInitialData } from "../src/db/seed.js";
import { MatchEventBus } from "../src/events.js";
import { BallSimulator } from "../src/simulator/ballSimulator.js";

describe("Predictions & leaderboard (M4)", () => {
  let app: ReturnType<typeof createApp>["app"];
  let adminToken: string;
  let fan1Token: string;
  let fan2Token: string;
  let eventBus: MatchEventBus;

  beforeEach(async () => {
    const config = loadConfig({
      NODE_ENV: "test",
      DB_DRIVER: "memory",
      JWT_SECRET: "test-jwt-secret-123456",
      ADMIN_EMAIL: "admin@test.local",
      ADMIN_PASSWORD: "AdminPassword123!",
      ENABLE_DEMO_SIMULATOR: "false",
      DEMO_OVERS_LIMIT: "3",
    });
    const store = new MemoryStore();
    await store.init();
    await seedInitialData(store, config);

    eventBus = new MatchEventBus();
    // Deterministic roll 0.45 => always 1 legal run => 6 runs in an over => bucket "6-10"
    const simulator = new BallSimulator(store, eventBus, () => 0.45);
    app = createApp({ config, store, eventBus, simulator }).app;

    const admin = await request(app)
      .post("/api/auth/login")
      .send({ email: "admin@test.local", password: "AdminPassword123!" });
    adminToken = admin.body.token;

    const f1 = await request(app)
      .post("/api/auth/signup")
      .send({ email: "fan1@test.local", password: "password123", name: "Alice" });
    fan1Token = f1.body.token;

    const f2 = await request(app)
      .post("/api/auth/signup")
      .send({ email: "fan2@test.local", password: "password123", name: "Bob" });
    fan2Token = f2.body.token;
  });

  it("scores exact bucket 10, adjacent bucket 3, and far bucket 0", () => {
    expect(scorePrediction("0-5", 4)).toBe(10);
    expect(scorePrediction("6-10", 4)).toBe(3);
    expect(scorePrediction("11+", 4)).toBe(0);

    expect(scorePrediction("6-10", 6)).toBe(10);
    expect(scorePrediction("0-5", 6)).toBe(3);
    expect(scorePrediction("11+", 6)).toBe(3);

    expect(scorePrediction("11+", 14)).toBe(10);
    expect(scorePrediction("6-10", 14)).toBe(3);
    expect(scorePrediction("0-5", 14)).toBe(0);
  });

  it("prevents duplicate predictions, locks once an over starts, and scores live leaderboard", async () => {
    // Alice predicts exact bucket "6-10" for innings 1, over 1
    const p1 = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/predictions`)
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(p1.status).toBe(201);

    // Duplicate rejected (409)
    const dup = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/predictions`)
      .set("Authorization", `Bearer ${fan1Token}`)
      .send({ innings: 1, over: 1, bucket: "0-5" });
    expect(dup.status).toBe(409);

    // Bob predicts adjacent bucket "11+"
    const p2 = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/predictions`)
      .set("Authorization", `Bearer ${fan2Token}`)
      .send({ innings: 1, over: 1, bucket: "11+" });
    expect(p2.status).toBe(201);

    let boardEventCount = 0;
    eventBus.onLeaderboard(() => {
      boardEventCount += 1;
    });

    // Simulate 1 ball => over 1 is now LOCKED
    await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "step", count: 1 });

    const fan3 = await request(app)
      .post("/api/auth/signup")
      .send({ email: "fan3@test.local", password: "password123", name: "Carol" });
    const lockedRes = await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/predictions`)
      .set("Authorization", `Bearer ${fan3.body.token}`)
      .send({ innings: 1, over: 1, bucket: "6-10" });
    expect(lockedRes.status).toBe(409);

    // Complete over 1 (5 more legal balls => 6 total runs => bucket "6-10")
    await request(app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${adminToken}`)
      .send({ action: "step", count: 5 });

    await new Promise((r) => setTimeout(r, 30));

    const lbRes = await request(app).get(`/api/matches/${DEMO_MATCH_ID}/leaderboard`);
    expect(lbRes.status).toBe(200);
    expect(boardEventCount).toBe(1);
    expect(lbRes.body.leaderboard).toEqual([
      expect.objectContaining({ rank: 1, userName: "Alice", points: 10, correctPredictions: 1 }),
      expect.objectContaining({ rank: 2, userName: "Bob", points: 3, adjacentPredictions: 1 }),
    ]);
  });
});
