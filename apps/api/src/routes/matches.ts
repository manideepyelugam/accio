import { Router } from "express";
import type { MatchService } from "../services/matchService.js";

export function createMatchesRouter(matchService: MatchService): Router {
  const router = Router();

  router.get("/", async (_req, res, next) => {
    try {
      const matches = await matchService.listMatchesWithScore();
      res.json({ matches });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", async (req, res, next) => {
    try {
      const data = await matchService.getMatchWithScore(req.params.id);
      if (!data) {
        res.status(404).json({ error: "Match not found" });
        return;
      }
      res.json({ match: { ...data.match, scoreboard: data.scoreboard } });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/balls", async (req, res, next) => {
    try {
      const rawSince = req.query.since;
      let sinceSeq = 0;
      if (rawSince !== undefined) {
        const parsed = Number(rawSince);
        if (!Number.isInteger(parsed) || parsed < 0) {
          res.status(400).json({ error: "Query param 'since' must be a non-negative integer" });
          return;
        }
        sinceSeq = parsed;
      }

      const balls = await matchService.getBallsSince(req.params.id, sinceSeq);
      if (balls === null) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      res.json({ balls });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
