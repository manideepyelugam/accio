import cors from "cors";
import express, { type Express, type NextFunction, type Request, type Response } from "express";
import type { AppConfig } from "./config.js";
import type { Store } from "./db/index.js";
import { MatchEventBus } from "./events.js";
import { createAuthRouter } from "./routes/auth.js";
import { createMatchesRouter } from "./routes/matches.js";
import { createSimulateRouter } from "./routes/simulate.js";
import { MatchService } from "./services/matchService.js";
import { BallSimulator } from "./simulator/ballSimulator.js";

export interface AppDependencies {
  config: AppConfig;
  store: Store;
  eventBus?: MatchEventBus;
  simulator?: BallSimulator;
}

export function createApp(deps: AppDependencies): {
  app: Express;
  eventBus: MatchEventBus;
  simulator: BallSimulator;
  matchService: MatchService;
} {
  const { config, store } = deps;
  const eventBus = deps.eventBus ?? new MatchEventBus();
  const simulator = deps.simulator ?? new BallSimulator(store, eventBus);
  const matchService = new MatchService(store);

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
    createSimulateRouter({
      store,
      simulator,
      jwtSecret: config.JWT_SECRET,
      defaultIntervalMs: config.SIMULATOR_INTERVAL_MS,
    })
  );

  app.use((_req, res) => {
    res.status(404).json({ error: "Not found" });
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    console.error("[api] Unhandled error:", err);
    res.status(500).json({ error: "Internal server error" });
  });

  return { app, eventBus, simulator, matchService };
}
