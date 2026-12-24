import { Router } from "express";
import { z } from "zod";
import type { Store } from "../db/index.js";
import { createAuthMiddleware } from "../middleware/auth.js";
import type { BallSimulator } from "../simulator/ballSimulator.js";

const SimulateBodySchema = z
  .object({
    action: z.enum(["step", "start", "stop", "reset"]).default("step"),
    count: z.number().int().min(1).max(30).default(1),
    intervalMs: z.number().int().min(100).max(3000).optional(),
    loopForever: z.boolean().optional(),
  })
  .default({});

export function createSimulateRouter(options: {
  store: Store;
  simulator: BallSimulator;
  jwtSecret: string;
  defaultIntervalMs: number;
}): Router {
  const { store, simulator, jwtSecret, defaultIntervalMs } = options;
  const router = Router();
  const { requireAuth, requireRole } = createAuthMiddleware(jwtSecret);

  // POST /api/matches/:id/simulate — admin only
  router.post("/:id/simulate", requireAuth, requireRole("admin"), async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      const parsed = SimulateBodySchema.safeParse(req.body ?? {});
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid simulate payload",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const { action, count, intervalMs, loopForever } = parsed.data;

      if (action === "start") {
        const ms = intervalMs ?? defaultIntervalMs;
        simulator.start(matchId, ms, loopForever ?? matchId === "demo");
        res.json({ status: "started", matchId, intervalMs: ms });
        return;
      }

      if (action === "stop") {
        const stopped = simulator.stop(matchId);
        res.json({ status: stopped ? "stopped" : "not_running", matchId });
        return;
      }

      if (action === "reset") {
        const result = await simulator.reset(matchId, false);
        res.json({ status: "reset", match: result.match, scoreboard: result.scoreboard });
        return;
      }

      const generated = [];
      let lastScoreboard = null;
      for (let i = 0; i < count; i += 1) {
        const step = await simulator.stepOnce(matchId, {
          loopForever: loopForever ?? matchId === "demo",
        });
        if (!step) break;
        generated.push(step.ball);
        lastScoreboard = step.scoreboard;
      }

      res.json({
        status: "simulated",
        matchId,
        count: generated.length,
        balls: generated,
        ball: generated[generated.length - 1] ?? null,
        scoreboard: lastScoreboard,
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
