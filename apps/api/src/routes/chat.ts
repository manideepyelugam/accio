import crypto from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import type { AiService } from "../ai/aiService.js";
import type { Store } from "../db/index.js";
import type { MatchEventBus } from "../events.js";
import { createAuthMiddleware } from "../middleware/auth.js";
import { SlidingWindowRateLimiter } from "../services/rateLimiter.js";

const PostChatSchema = z.object({
  text: z.string().trim().min(1, "Message cannot be empty").max(400, "Message too long (max 400 chars)"),
});

export function createChatRouter(options: {
  store: Store;
  eventBus: MatchEventBus;
  aiService: AiService;
  jwtSecret: string;
  rateLimitMax: number;
  rateLimitWindowMs: number;
}): Router {
  const { store, eventBus, aiService, jwtSecret, rateLimitMax, rateLimitWindowMs } = options;
  const router = Router();
  const { requireAuth } = createAuthMiddleware(jwtSecret);
  const limiter = new SlidingWindowRateLimiter(rateLimitMax, rateLimitWindowMs);

  // GET /api/matches/:id/chat
  router.get("/:id/chat", async (req, res, next) => {
    try {
      const match = await store.getMatch(req.params.id);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }
      const rawLimit = req.query.limit ? Number(req.query.limit) : 50;
      const limit = Number.isFinite(rawLimit) ? rawLimit : 50;
      const messages = await store.listChatMessages(req.params.id, limit);
      res.json({ messages });
    } catch (err) {
      next(err);
    }
  });

  // POST /api/matches/:id/chat { text }
  router.post("/:id/chat", requireAuth, async (req, res, next) => {
    try {
      const matchId = req.params.id;
      const match = await store.getMatch(matchId);
      if (!match) {
        res.status(404).json({ error: "Match not found" });
        return;
      }

      const parsed = PostChatSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: "Invalid chat message",
          details: parsed.error.flatten().fieldErrors,
        });
        return;
      }

      const rateKey = `${matchId}:${req.user!.sub}`;
      const limitResult = limiter.consume(rateKey);
      if (!limitResult.allowed) {
        const retryAfterSec = Math.max(1, Math.ceil(limitResult.retryAfterMs / 1000));
        res.setHeader("Retry-After", String(retryAfterSec));
        res.status(429).json({
          error: `Rate limit exceeded: max ${rateLimitMax} messages per ${Math.round(rateLimitWindowMs / 1000)} seconds`,
          retryAfterSec,
        });
        return;
      }

      const moderation = await aiService.moderateMessage(parsed.data.text);
      if (!moderation.allowed) {
        res.status(422).json({
          error: moderation.reason ?? "Message blocked by moderation",
        });
        return;
      }

      const message = await store.createChatMessage({
        id: crypto.randomUUID(),
        matchId,
        userId: req.user!.sub,
        userName: req.user!.name,
        text: parsed.data.text,
      });

      eventBus.emitChat({ matchId, message });
      res.status(201).json({ message });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
