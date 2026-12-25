import http from "node:http";
import type { AddressInfo } from "node:net";
import type { WsServerMessage } from "@krikbuzz/shared";
import { afterEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createApp } from "../src/app.js";
import { loadConfig } from "../src/config.js";
import { MemoryStore } from "../src/db/memoryStore.js";
import { DEMO_MATCH_ID, seedInitialData } from "../src/db/seed.js";
import { MatchEventBus } from "../src/events.js";
import { BallSimulator } from "../src/simulator/ballSimulator.js";
import { InProcessPubSub, WsHub, type MatchPubSub } from "../src/ws/index.js";

interface TestInstance {
  server: http.Server;
  port: number;
  store: MemoryStore;
  eventBus: MatchEventBus;
  simulator: BallSimulator;
  wsHub: WsHub;
  pubsub: MatchPubSub;
  close: () => Promise<void>;
}

async function startInstance(options: {
  store?: MemoryStore;
  pubsub?: MatchPubSub;
  oversLimit?: number;
} = {}): Promise<TestInstance> {
  const config = loadConfig({
    NODE_ENV: "test",
    DB_DRIVER: "memory",
    JWT_SECRET: "test-jwt-secret-123456",
    ENABLE_DEMO_SIMULATOR: "false",
    DEMO_OVERS_LIMIT: String(options.oversLimit ?? 5),
  });

  const store = options.store ?? new MemoryStore();
  if (!options.store) {
    await store.init();
    await seedInitialData(store, config);
  }

  const eventBus = new MatchEventBus();
  const simulator = new BallSimulator(store, eventBus, () => 0.45);
  const pubsub = options.pubsub ?? new InProcessPubSub();
  const { app } = createApp({ config, store, eventBus, simulator });

  const server = http.createServer(app);
  const wsHub = new WsHub({ server, store, eventBus, pubsub });

  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const port = (server.address() as AddressInfo).port;

  return {
    server,
    port,
    store,
    eventBus,
    simulator,
    wsHub,
    pubsub,
    close: async () => {
      simulator.stopAll();
      await wsHub.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

function connectClient(
  port: number,
  query: string
): Promise<{
  ws: WebSocket;
  messages: WsServerMessage[];
  waitForBallSeqs: (expectedCount: number, timeoutMs?: number) => Promise<number[]>;
  waitForClose: () => Promise<{ code: number; reason: string }>;
}> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws${query}`);
    const messages: WsServerMessage[] = [];
    const waiters: Array<() => void> = [];

    ws.on("message", (data) => {
      messages.push(JSON.parse(data.toString()) as WsServerMessage);
      for (const w of waiters.splice(0)) w();
    });

    const waitForBallSeqs = async (expectedCount: number, timeoutMs = 2000) => {
      const deadline = Date.now() + timeoutMs;
      while (true) {
        const seqs = messages
          .filter((m) => m.type === "ball")
          .map((m) => m.seq);
        if (seqs.length >= expectedCount) {
          return seqs;
        }
        if (Date.now() > deadline) {
          throw new Error(
            `Timed out waiting for ${expectedCount} balls; got ${seqs.length}: [${seqs.join(",")}]`
          );
        }
        await new Promise<void>((r) => {
          const timer = setTimeout(r, 20);
          waiters.push(() => {
            clearTimeout(timer);
            r();
          });
        });
      }
    };

    const waitForClose = () =>
      new Promise<{ code: number; reason: string }>((res) => {
        if (ws.readyState === WebSocket.CLOSED) {
          res({ code: 1000, reason: "" });
          return;
        }
        ws.once("close", (code, reason) =>
          res({ code, reason: reason.toString() })
        );
      });

    ws.once("open", () =>
      resolve({ ws, messages, waitForBallSeqs, waitForClose })
    );
    ws.once("error", reject);
  });
}

describe("WebSocket hub (M3 & G1)", () => {
  const activeInstances: TestInstance[] = [];

  afterEach(async () => {
    while (activeInstances.length > 0) {
      await activeInstances.pop()!.close();
    }
  });

  it("fans out every ball to 50 concurrent clients within 1 second", async () => {
    const inst = await startInstance();
    activeInstances.push(inst);

    const clients = await Promise.all(
      Array.from({ length: 50 }, () =>
        connectClient(inst.port, `?matchId=${DEMO_MATCH_ID}&since=0`)
      )
    );
    expect(inst.wsHub.getClientCount(DEMO_MATCH_ID)).toBe(50);

    const startedAt = Date.now();
    await inst.simulator.stepOnce(DEMO_MATCH_ID);
    await inst.simulator.stepOnce(DEMO_MATCH_ID);
    await inst.simulator.stepOnce(DEMO_MATCH_ID);

    const results = await Promise.all(
      clients.map((c) => c.waitForBallSeqs(3, 1000))
    );
    const elapsedMs = Date.now() - startedAt;

    expect(elapsedMs).toBeLessThan(1000);
    for (const seqs of results) {
      expect(seqs).toEqual([1, 2, 3]);
    }

    for (const c of clients) c.ws.close();
  });

  it("replays missed balls strictly in order with no duplicates before live balls", async () => {
    const inst = await startInstance();
    activeInstances.push(inst);

    // Balls 1..3 while fan is connected
    for (let i = 0; i < 3; i += 1) {
      await inst.simulator.stepOnce(DEMO_MATCH_ID);
    }

    // Balls 4..7 while fan is offline
    for (let i = 0; i < 4; i += 1) {
      await inst.simulator.stepOnce(DEMO_MATCH_ID);
    }

    // Reconnect from seq=3 and immediately emit live balls 8 and 9
    const reconnected = await connectClient(
      inst.port,
      `?matchId=${DEMO_MATCH_ID}&since=3`
    );
    await inst.simulator.stepOnce(DEMO_MATCH_ID);
    await inst.simulator.stepOnce(DEMO_MATCH_ID);

    const seqs = await reconnected.waitForBallSeqs(6, 1500);
    expect(seqs).toEqual([4, 5, 6, 7, 8, 9]);

    // Ensure no extra duplicate arrives shortly after
    await new Promise((r) => setTimeout(r, 80));
    const finalSeqs = reconnected.messages
      .filter((m) => m.type === "ball")
      .map((m) => m.seq);
    expect(finalSeqs).toEqual([4, 5, 6, 7, 8, 9]);

    reconnected.ws.close();
  });

  it("buffers live balls arriving while async replay is in progress without gaps or dupes", async () => {
    const store = new MemoryStore();
    await store.init();
    await seedInitialData(store, loadConfig({ NODE_ENV: "test", DEMO_OVERS_LIMIT: "5" }));

    // Slow down getAllBalls slightly to force live balls to hit the replay buffer.
    const originalGetAllBalls = store.getAllBalls.bind(store);
    store.getAllBalls = async (matchId: string) => {
      await new Promise((r) => setTimeout(r, 60));
      return originalGetAllBalls(matchId);
    };

    const inst = await startInstance({ store });
    activeInstances.push(inst);

    await inst.simulator.stepOnce(DEMO_MATCH_ID); // seq 1
    await inst.simulator.stepOnce(DEMO_MATCH_ID); // seq 2

    const client = await connectClient(
      inst.port,
      `?matchId=${DEMO_MATCH_ID}&since=0`
    );

    // Emit seq 3 and 4 while getAllBalls is still sleeping!
    await inst.simulator.stepOnce(DEMO_MATCH_ID); // seq 3
    await inst.simulator.stepOnce(DEMO_MATCH_ID); // seq 4

    const seqs = await client.waitForBallSeqs(4, 1500);
    expect(seqs).toEqual([1, 2, 3, 4]);

    await new Promise((r) => setTimeout(r, 60));
    expect(
      client.messages.filter((m) => m.type === "ball").map((m) => m.seq)
    ).toEqual([1, 2, 3, 4]);

    client.ws.close();
  });

  it("resets client lastSentSeq on match reset so looped demo balls are delivered", async () => {
    const inst = await startInstance({ oversLimit: 1 });
    activeInstances.push(inst);

    const client = await connectClient(
      inst.port,
      `?matchId=${DEMO_MATCH_ID}&since=0`
    );

    // 1-over match, 1 run/ball => 12 balls finish tie, 13th triggers reset + new seq 1
    for (let i = 0; i < 13; i += 1) {
      await inst.simulator.stepOnce(DEMO_MATCH_ID, { loopForever: true });
    }

    const seqs = await client.waitForBallSeqs(13, 2000);
    expect(seqs.slice(0, 12)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect(seqs[12]).toBe(1);
    expect(client.messages.some((m) => m.type === "reset")).toBe(true);

    client.ws.close();
  });

  it("fans out balls across 2 separate API/WS instances via shared pub/sub (G1)", async () => {
    const sharedStore = new MemoryStore();
    await sharedStore.init();
    await seedInitialData(
      sharedStore,
      loadConfig({ NODE_ENV: "test", DEMO_OVERS_LIMIT: "5" })
    );
    const sharedPubSub = new InProcessPubSub();

    const instanceA = await startInstance({
      store: sharedStore,
      pubsub: sharedPubSub,
    });
    const instanceB = await startInstance({
      store: sharedStore,
      pubsub: sharedPubSub,
    });
    activeInstances.push(instanceA, instanceB);

    const fanOnA = await connectClient(
      instanceA.port,
      `?matchId=${DEMO_MATCH_ID}&since=0`
    );
    const fanOnB = await connectClient(
      instanceB.port,
      `?matchId=${DEMO_MATCH_ID}&since=0`
    );

    // Simulator runs only on Instance A
    await instanceA.simulator.stepOnce(DEMO_MATCH_ID);
    await instanceA.simulator.stepOnce(DEMO_MATCH_ID);

    const [seqsA, seqsB] = await Promise.all([
      fanOnA.waitForBallSeqs(2, 1000),
      fanOnB.waitForBallSeqs(2, 1000),
    ]);

    expect(seqsA).toEqual([1, 2]);
    expect(seqsB).toEqual([1, 2]);

    fanOnA.ws.close();
    fanOnB.ws.close();
  });

  it("rejects invalid matchId or since query parameters with close code 1008", async () => {
    const inst = await startInstance();
    activeInstances.push(inst);

    const missingMatch = await connectClient(inst.port, "?since=0");
    const closedMissing = await missingMatch.waitForClose();
    expect(closedMissing.code).toBe(1008);

    const badSince = await connectClient(
      inst.port,
      `?matchId=${DEMO_MATCH_ID}&since=-5`
    );
    const closedBadSince = await badSince.waitForClose();
    expect(closedBadSince.code).toBe(1008);

    const unknownMatch = await connectClient(
      inst.port,
      "?matchId=does-not-exist&since=0"
    );
    const closedUnknown = await unknownMatch.waitForClose();
    expect(closedUnknown.code).toBe(1008);
  });
});
