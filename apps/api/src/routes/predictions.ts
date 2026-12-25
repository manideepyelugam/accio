import { Router } from "express";
import { z } from "zod";
import { DuplicatePredictionError, type Store } from "../db/index.js";
import { createAuthMiddleware } from "../middleware/auth.js";
import {
  PredictionLockedError,
  PredictionValidationError,
  type PredictionService,
} from "../services/predictionService.js";

const SubmitPredictionSchema = z.object({
  innings: z.coerce.number().int().min(1).max(2),
  over: z.coerce.number().int().min(1),
  bucket: z.enum(["0-5", "6-10", "11+"]),
});

export function createPredictionsRouter(options: {
  store: Store;
  predictionService: PredictionService;
  jwtSecret: string;
}): Router {
  const { store, predictionService, jwtSecret } = options;
  const router = Router();
  const { requireAuth } = createAuthMiddleware(jwtSecret);

  // POST /api/matches/:id/predictions { innings, over, bucket }
  router.post("/:id/predictions", requireAuth, async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      const parsed = SubmitPredictionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid prediction payload",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const prediction = await predictionService.submitPrediction({
        matchId,
        userId: req.user!.sub,
        innings: parsed.data.innings,
        over: parsed.data.over,
        bucket: parsed.data.bucket,
      });

      res.status(201).json({ prediction });
    } catch (err) {
      if (err instanceof PredictionLockedError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof DuplicatePredictionError) {
        res.status(409).json({ error: err.message });
        return;
      }
      if (err instanceof PredictionValidationError) {
        res.status(400).json({ error: err.message });
        return;
      }
      next(err);
    }
  });

  // GET /api/matches/:id/predictions/me
  router.get("/:id/predictions/me", requireAuth, async (req, res, next) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }
      const predictions = await predictionService.getUserPredictions(
        req.params.id,
        req.user!.sub
      );
      res.json({ predictions });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/matches/:id/leaderboard
  router.get("/:id/leaderboard", async (req, res, next) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }
      const leaderboard = await predictionService.getLeaderboard(req.params.id);
      res.json({ leaderboard });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
