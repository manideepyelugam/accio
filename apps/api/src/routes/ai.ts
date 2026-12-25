import { Router } from "express";
import { z } from "zod";
import type { AiService } from "../ai/aiService.js";
import type { Store } from "../db/index.js";

const AskSchema = z.object({
  question: z.string().trim().min(1, "Question is required").max(300),
});

export function createAiRouter(options: {
  store: Store;
  aiService: AiService;
}): Router {
  const { store, aiService } = options;
  const router = Router();

  // POST /api/matches/:id/ask { question } -> { answer }
  router.post("/:id/ask", async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      const parsed = AskSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid question payload",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const answer = await aiService.askMatch(matchId, parsed.data.question);
      res.json({ answer });
    } catch (err) {
      next(err);
    }
  });

  // GET /api/matches/:id/summary -> { summaries: InningsSummary[] } (G2)
  router.get("/:id/summary", async (req, res, next) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }
      const summaries = await store.getInningsSummaries(req.params.id);
      res.json({ summaries });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
