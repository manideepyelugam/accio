import request from "supertest";
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryStore } from "../src/db/memoryStore.js";
import { DEMO_MATCH_ID, seedInitialData } from "../src/db/seed.js";
import { MatchEventBus } from "../src/events.js";
import { BallSimulator } from "../src/simulator/ballSimulator.js";

async function setupTestApp(oversLimit = 1) {
  const config = loadConfig({
    NODE_ENV: "test",
    DB_DRIVER: "memory",
    JWT_SECRET: "test-jwt-secret-123456",
    ADMIN_EMAIL: "admin@test.local",
    ADMIN_PASSWORD: "AdminPassword123!",
    ADMIN_NAME: "Test Admin",
    ENABLE_DEMO_SIMULATOR: "false",
    DEMO_OVERS_LIMIT: String(oversLimit),
  });
  const store = new MemoryStore();
  await store.init();
  await seedInitialData(store, config);

  const eventBus = new MatchEventBus();
  // Deterministic RNG returning 0.45 (always 1 legal run) for predictable loop tests.
  const simulator = new BallSimulator(store, eventBus, () => 0.45);
  const { app } = createApp({ config, store, eventBus, simulator });

  return { app, store, simulator, eventBus };
}

describe("Day 1 API contract", () => {
  let ctx: Awaited<ReturnType<typeof setupTestApp>>;

  beforeEach(async () => {
    ctx = await setupTestApp(1);
  });

  it("GET /api/health returns { status: 'ok' }", async () => {
    const res = await request(ctx.app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok" });
  });

  it("supports signup, login, duplicate email rejection, and /me bearer auth", async () => {
    const signup = await request(ctx.app)
      .post("/api/auth/signup")
      .send({ email: "virat@fan.com", password: "password123", name: "Fan One" });

    expect(signup.status).toBe(201);
    expect(signup.body.token).toBeTypeOf("string");
    expect(signup.body.user.role).toBe("fan");
    expect(signup.body.user.passwordHash).toBeUndefined();

    // Duplicate email rejected
    const dup = await request(ctx.app)
      .post("/api/auth/signup")
      .send({ email: "virat@fan.com", password: "password123", name: "Fan Dup" });
    expect(dup.status).toBe(409);

    // Wrong password rejected
    const badLogin = await request(ctx.app)
      .post("/api/auth/login")
      .send({ email: "virat@fan.com", password: "wrong" });
    expect(badLogin.status).toBe(401);

    // Valid login succeeds
    const login = await request(ctx.app)
      .post("/api/auth/login")
      .send({ email: "virat@fan.com", password: "password123" });
    expect(login.status).toBe(200);
    expect(login.body.token).toBeTypeOf("string");

    // /me works with bearer token and rejects without token
    const noAuth = await request(ctx.app).get("/api/auth/me");
    expect(noAuth.status).toBe(401);

    const me = await request(ctx.app)
      .get("/api/auth/me")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(me.status).toBe(200);
    expect(me.body.user.email).toBe("virat@fan.com");
  });

  it("enforces admin-only RBAC on POST /api/matches/:id/simulate", async () => {
    const unauth = await request(ctx.app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .send({ action: "step" });
    expect(unauth.status).toBe(401);

    const fanSignup = await request(ctx.app)
      .post("/api/auth/signup")
      .send({ email: "fan@test.local", password: "password123", name: "Fan" });
    const fanForbidden = await request(ctx.app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${fanSignup.body.token}`)
      .send({ action: "step" });
    expect(fanForbidden.status).toBe(403);

    const adminLogin = await request(ctx.app)
      .post("/api/auth/login")
      .send({ email: "admin@test.local", password: "AdminPassword123!" });
    expect(adminLogin.body.user.role).toBe("admin");

    const simRes = await request(ctx.app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${adminLogin.body.token}`)
      .send({ action: "step", count: 3 });

    expect(simRes.status).toBe(200);
    expect(simRes.body.count).toBe(3);
    expect(simRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3]);
    expect(simRes.body.scoreboard.innings[0].runs).toBe(3);
    expect(simRes.body.scoreboard.innings[0].overs).toBe("0.3");
  });

  it("lists matches and replays balls strictly after ?since=<seq>", async () => {
    const adminLogin = await request(ctx.app)
      .post("/api/auth/login")
      .send({ email: "admin@test.local", password: "AdminPassword123!" });
    const token = adminLogin.body.token;

    await request(ctx.app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "step", count: 5 });

    const matchesRes = await request(ctx.app).get("/api/matches");
    expect(matchesRes.status).toBe(200);
    expect(matchesRes.body.matches.length).toBe(1);
    expect(matchesRes.body.matches[0].id).toBe(DEMO_MATCH_ID);
    expect(matchesRes.body.matches[0].scoreboard.lastSeq).toBe(5);

    const ballsRes = await request(ctx.app).get(
      `/api/matches/${DEMO_MATCH_ID}/balls?since=2`
    );
    expect(ballsRes.status).toBe(200);
    expect(ballsRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([3, 4, 5]);

    const invalidSince = await request(ctx.app).get(
      `/api/matches/${DEMO_MATCH_ID}/balls?since=-1`
    );
    expect(invalidSince.status).toBe(400);
  });

  it("loops the demo match automatically across both innings and resets", async () => {
    const adminLogin = await request(ctx.app)
      .post("/api/auth/login")
      .send({ email: "admin@test.local", password: "AdminPassword123!" });
    const token = adminLogin.body.token;

    let resetCount = 0;
    ctx.eventBus.onMatchReset(() => {
      resetCount += 1;
    });

    // With 1 over limit and deterministic 1 run/ball:
    // Inn 1: 6 balls -> 6/0 (1.0)
    // Inn 2: 6 balls -> 6/0 (1.0) -> Match tied
    // Ball 13 triggers loop reset and records seq=1 of loop 1!
    const simRes = await request(ctx.app)
      .post(`/api/matches/${DEMO_MATCH_ID}/simulate`)
      .set("Authorization", `Bearer ${token}`)
      .send({ action: "step", count: 13, loopForever: true });

    expect(simRes.status).toBe(200);
    expect(resetCount).toBe(1);
    expect(simRes.body.ball.seq).toBe(1);
    expect(simRes.body.ball.innings).toBe(1);

    const matchAfter = await ctx.store.getMatch(DEMO_MATCH_ID);
    expect(matchAfter?.loopCount).toBe(1);
  });
});
