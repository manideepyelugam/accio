import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import { AiService } from "./ai/aiService.js";
import { GeminiClient, type LlmClient } from "./ai/llmClient.js";
import type { AppConfig } from "./config.js";
import type { Store } from "./db/index.js";
import { MatchEventBus } from "./events.js";
import { createAiRouter } from "./routes/ai.js";
import { createAuthRouter } from "./routes/auth.js";
import { createChatRouter } from "./routes/chat.js";
import { createMatchesRouter } from "./routes/matches.js";
import { createPredictionsRouter } from "./routes/predictions.js";
import { createSimulateRouter } from "./routes/simulate.js";
import { MatchService } from "./services/matchService.js";
import { PredictionService } from "./services/predictionService.js";
import { BallSimulator } from "./simulator/ballSimulator.js";

export interface AppDependencies {
  config: AppConfig;
  store: Store;
  eventBus?: MatchEventBus;
  simulator?: BallSimulator;
  llmClient?: LlmClient;
}

export function createApp(deps: AppDependencies): {
  app: Express;
  eventBus: MatchEventBus;
  simulator: BallSimulator;
  matchService: MatchService;
  predictionService: PredictionService;
  aiService: AiService;
} {
  const { config, store } = deps;
  const eventBus = deps.eventBus ?? new MatchEventBus();
  const simulator = deps.simulator ?? new BallSimulator(store, eventBus);
  const matchService = new MatchService(store);
  const predictionService = new PredictionService(store, eventBus);
  const llmClient =
    deps.llmClient ?? new GeminiClient(config.GEMINI_API_KEY, config.GEMINI_MODEL);
  const aiService = new AiService(store, eventBus, llmClient);

  predictionService.attachScoringListener();
  aiService.attachLiveListeners();

  const app = express();
  app.use(
    cors({
      origin: config.CORS_ORIGIN === "*" ? true : config.CORS_ORIGIN.split(",").map((s) => s.trim()),
      credentials: true,
    })
  );
  app.use(express.json({ limit: "256kb" }));

  // Required contract: GET /api/health -> { "status": "ok" }
  app.get("/api/health", (_req, res) => {
    res.json({ status: "ok" });
  });

  app.use(
    "/api/auth",
    createAuthRouter({
      store,
      jwtSecret: config.JWT_SECRET,
      jwtExpiresIn: config.JWT_EXPIRES_IN,
    })
  );

  app.use("/api/matches", createMatchesRouter(matchService));

  app.use(
    "/api/matches",
    createPredictionsRouter({
      store,
      predictionService,
      jwtSecret: config.JWT_SECRET,
    })
  );

  app.use(
    "/api/matches",
    createChatRouter({
      store,
      eventBus,
      aiService,
      jwtSecret: config.JWT_SECRET,
      rateLimitMax: config.CHAT_RATE_LIMIT_MAX,
      rateLimitWindowMs: config.CHAT_RATE_LIMIT_WINDOW_MS,
    })
  );

  app.use(
    "/api/matches",
    createAiRouter({
      store,
      aiService,
    })
  );

  app.use(
    "/api/matches",
    createSimulateRouter({
      store,
      simulator,
      jwtSecret: config.JWT_SECRET,
      defaultIntervalMs: config.SIMULATOR_INTERVAL_MS,
    })
  );

  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  // Serve built React PWA from the same origin when apps/web/dist exists.
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const webDistDir = path.resolve(currentDir, "../../web/dist");
  const webIndexHtml = path.join(webDistDir, "index.html");
  if (fs.existsSync(webIndexHtml)) {
    app.use(express.static(webDistDir));
    app.get("*", (_req, res) => {
      res.sendFile(webIndexHtml);
    });
  } else {
    app.use((_req, res) => {
      res.status(404).json({ error: "Not found" });
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[api] Unhandled error:", err);
    res.status(500).json({ error: "Internal server error" });
  });

  return { app, eventBus, simulator, matchService, predictionService, aiService };
}
