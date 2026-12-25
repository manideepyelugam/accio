import dotenv from "dotenv";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
dotenv.config({ path: path.resolve(__dirname, "../../../.env") });

const EnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  CORS_ORIGIN: z.string().default("http://localhost:5173"),
  DB_DRIVER: z.enum(["postgres", "memory"]).optional(),
  DATABASE_URL: z.string().optional(),
  REDIS_URL: z.string().optional(),
  JWT_SECRET: z.string().min(8).default("dev-secret-change-in-production"),
  JWT_EXPIRES_IN: z.string().default("7d"),
  ADMIN_EMAIL: z.string().email().optional(),
  ADMIN_PASSWORD: z.string().min(6).optional(),
  ADMIN_NAME: z.string().default("Match Admin"),
  ENABLE_DEMO_SIMULATOR: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  SIMULATOR_INTERVAL_MS: z.coerce.number().int().min(100).max(3000).default(2500),
  DEMO_OVERS_LIMIT: z.coerce.number().int().min(1).max(20).default(5),
  CHAT_RATE_LIMIT_MAX: z.coerce.number().int().min(1).max(100).default(5),
  CHAT_RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).max(60000).default(10000),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().default("gemini-2.0-flash"),
});

export type AppConfig = z.infer<typeof EnvSchema> & {
  resolvedDbDriver: "postgres" | "memory";
};

export function loadConfig(overrides: Partial<NodeJS.ProcessEnv> = {}): AppConfig {
  const parsed = EnvSchema.parse({ ...process.env, ...overrides });
  const resolvedDbDriver =
    parsed.DB_DRIVER ?? (parsed.DATABASE_URL ? "postgres" : "memory");
  return { ...parsed, resolvedDbDriver };
}
