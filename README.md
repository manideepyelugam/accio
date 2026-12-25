# Krikbuzz Live

A real-time, mobile-first cricket match centre with sub-second WebSocket fan-out, ordered reconnect replay, over predictions, moderated fan chat, and grounded AI commentary & Q&A.

See [ARCHITECTURE.md](./ARCHITECTURE.md) for the system diagram, data model, replay protocol, trade-offs, and 100k-fan scaling plan.

## Feature Status

| Requirement | Description | Status |
| --- | --- | --- |
| **M1** | Auth & RBAC (`signup`, `login`, `me`, JWT Bearer, server-enforced `fan`/`admin`) | Done |
| **M2** | Sequenced live feed (`UNIQUE (match_id, seq)`), exact scoreboard (legal balls, extras, RR) | Done |
| **M3** | WebSocket `/ws?matchId=<id>&since=<seq>` (<1 s fan-out to 50 clients, ordered replay) | Done |
| **M4** | Over predictions (`0-5`, `6-10`, `11+`), lock on over start, unique/fan/over, `10`/`3` scoring, live leaderboard | Done |
| **M5** | Realtime fan chat, 5 msgs / 10 s rate limit (HTTP 429), AI + local moderation (HTTP 422) | Done |
| **M6** | Async non-blocking ball commentary + grounded "Ask the match" with refusal & numeric guardrail | Done |
| **M7** | Responsive mobile-first UI, native `<dialog>`, keyboard/ARIA basics, loading/empty/error states | Done |
| **G1** | Multi-instance WebSocket scaling adapter with Redis pub/sub (`REDIS_URL`) | Done |
| **G2** | 3-highlight AI innings summary generated when an innings ends (`GET /api/matches/:id/summary`) | Done |
| **Bonus** | Browser wicket push notification toggle, offline PWA (`manifest.webmanifest` + `sw.js` + cache), voice "Ask the match" (Web Speech API) | Done |

## Test Logins & Roles

| Role | Email | Password | Notes |
| --- | --- | --- | --- |
| **Admin** | `admin@krikbuzz.local` (or `ADMIN_EMAIL` env) | `AdminChangeMe123!` (or `ADMIN_PASSWORD` env) | Seeded on server startup when both env vars are set; required for `POST /api/matches/:id/simulate`. |
| **Fan** | Sign up via UI or `POST /api/auth/signup` | Any password (≥ 6 chars) | Public signups always receive the `fan` role; cannot call `/simulate` (HTTP 403). |

> Change `ADMIN_PASSWORD` and `JWT_SECRET` in any public deployment.

## Environment Variables (`.env.example`)

Copy `.env.example` to `.env` (never commit `.env` or real keys):

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `4000` | API & WebSocket server port |
| `NODE_ENV` | `development` | `development`, `test`, or `production` |
| `CORS_ORIGIN` | `http://localhost:5173` | Allowed origin(s) for CORS (comma-separated) |
| `DB_DRIVER` | `memory` | `postgres` (production/persistent) or `memory` (zero-dep local dev/tests) |
| `DATABASE_URL` | `postgres://krikbuzz:krikbuzz@localhost:5432/krikbuzz` | Postgres connection string when `DB_DRIVER=postgres` |
| `REDIS_URL` | `redis://localhost:6379` | Redis URL for G1 multi-instance WS pub/sub; **leave blank/commented** to use in-process fallback |
| `JWT_SECRET` | *(change in prod)* | Secret used to sign/verify Bearer JWTs (≥ 8 chars) |
| `JWT_EXPIRES_IN` | `7d` | JWT expiry duration |
| `ADMIN_EMAIL` | `admin@krikbuzz.local` | Seeded admin account email |
| `ADMIN_PASSWORD` | `AdminChangeMe123!` | Seeded admin account password |
| `ADMIN_NAME` | `Match Admin` | Display name for seeded admin |
| `ENABLE_DEMO_SIMULATOR` | `true` | Auto-start the always-live `demo` match simulator |
| `SIMULATOR_INTERVAL_MS` | `2500` | Milliseconds between simulated deliveries (100–3000) |
| `DEMO_OVERS_LIMIT` | `5` | Overs per innings in the looping `demo` match (1–20) |
| `GEMINI_API_KEY` | *(blank)* | Optional Gemini API key for live commentary, moderation, Q&A phrasing, and summaries; falls back to deterministic grounded logic when unset |

## Local Setup

```bash
npm install
cp .env.example .env
```

### Option A — Quick zero-dependency run (no Docker needed)
In `.env`, keep `DB_DRIVER=memory` and **comment out `REDIS_URL`**:
```env
DB_DRIVER=memory
# REDIS_URL=redis://localhost:6379
```
Then run in two terminals:
```bash
npm run dev:api   # API + WS + demo match simulator on http://localhost:4000
npm run dev:web   # Web client on http://localhost:5173
```

### Option B — Full Postgres + Redis
```bash
docker compose up -d
# In .env: set DB_DRIVER=postgres and keep REDIS_URL=redis://localhost:6379
npm run migrate
npm run dev:api   # Terminal 1
npm run dev:web   # Terminal 2
```

### Build, Typecheck & Tests
```bash
npm run build
npm run typecheck
npm test          # 6 test files, 22 tests (scoreboard, API, 50-client WS, predictions, chat, AI)
```

## Required API Contract

| Method | Path | Auth | Contract |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` |
| `POST` | `/api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET` | `/api/auth/me` | Bearer | `{ user }` |
| `GET` | `/api/matches` | Public | `{ matches }` with live scoreboard |
| `GET` | `/api/matches/:id` | Public | `{ match }` with live scoreboard |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `{ "balls": [...] }` every ball after `seq` |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | JSON `"type": "ball"` with increasing integer `"seq"` |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` (`0-5`, `6-10`, `11+`) |
| `GET` | `/api/matches/:id/predictions/me` | Bearer | Logged-in fan's predictions |
| `GET` | `/api/matches/:id/leaderboard` | Public | Live leaderboard |
| `GET` | `/api/matches/:id/chat` | Public | Recent chat history |
| `POST` | `/api/matches/:id/chat` | Bearer | `{ text }` (HTTP 429 rate limit, HTTP 422 moderation) |
| `POST` | `/api/matches/:id/ask` | Public | `{ question }` → `{ "answer": "..." }` |
| `GET` | `/api/matches/:id/summary` | Public | 3-highlight innings summaries (G2) |
| `POST` | `/api/matches/:id/simulate` | Admin | `{ action: "step"\|"start"\|"stop"\|"reset", count? }` |

## AI Usage Log

### Runtime AI inside the application
- **Provider:** Google Gemini REST API (`gemini-2.0-flash` by default, configurable via `GEMINI_MODEL`) called via Node 22 native `fetch` in [llmClient.ts](./apps/api/src/ai/llmClient.ts).
- **Per-ball commentary (M6a):** Fires asynchronously after each delivery is stored/broadcast; receives only the single ball JSON and checks generated numbers against the input payload.
- **Chat moderation (M5):** Fast local abuse/spam regex check + Gemini `ALLOW`/`BLOCK` verdict when `GEMINI_API_KEY` is set; returns HTTP 422 before persist/broadcast.
- **"Ask the match" (M6b):** Computes exact stats deterministically first, refuses unsupported topics before calling the LLM, and enforces a numeric grounding guardrail (falls back to verified deterministic text if any unverified number appears).
- **Innings summary (G2):** Produces 3 grounded highlights when an innings concludes.

### AI-assisted development log
| Phase | Tool / Assistant | What it was used for | Human review / verification |
| --- | --- | --- | --- |
| Day 1 (`2026-12-24`) | Antigravity (Gemini) | Monorepo scaffold, Postgres/Memory `Store` interface, auth/RBAC routes, scoreboard calculation, looping demo simulator, unit & API tests | Reviewed schema/RBAC, ran `build`, `typecheck`, `npm test` (9/9 passing), committed manually in 5 commits |
| Day 2 (`2026-12-25`) | Antigravity (Gemini) | `WsHub` ordered replay buffer, `RedisPubSub` adapter (G1), 50-client fan-out & reconnect tests | Verified 15/15 passing tests, committed manually in 3 commits |
| Days 3–5 (`2026-12-25`) | Antigravity (Gemini) | Predictions/leaderboard (M4), chat rate limit & moderation (M5), grounded `AiService` (M6/G2), mobile-first PWA UI (M7/Bonus), tests & docs | Verified 22/22 passing tests, ran secret scan on git history, committed manually |
