# Krikbuzz Live

A real-time, mobile-first cricket match centre with sub-second WebSocket fan-out, ordered reconnect replay, over predictions, moderated fan chat, and grounded AI commentary & Q&A.

## Architecture

```mermaid
flowchart LR
  Sim["Demo Ball Simulator\n(always-live demo match)"] --> Store["Store\n(Postgres / Memory)"]
  Sim --> Bus["MatchEventBus"]
  API["Express API\n(Auth · Matches · Predictions · Chat · Ask)"] --> Store
  API --> Bus
  Bus --> AI["AiService (async)\n(Commentary · Summary · Guardrails)"]
  AI --> Store
  Bus --> PubSub["Pub/Sub Adapter\n(Redis / In-Process)"]
  PubSub --> WS1["WS Hub Instance 1\n(/ws?matchId&since)"]
  PubSub --> WS2["WS Hub Instance 2\n(/ws?matchId&since)"]
  WS1 --> Web["React + Vite PWA\n(Mobile-First Client)"]
  WS2 --> Web
```

## Features Implemented

### Mandatory (M1–M7)
- **M1 Auth & RBAC:** `POST /api/auth/signup`, `POST /api/auth/login`, `GET /api/auth/me` with bcrypt password hashing, JWT Bearer auth, and server-enforced `fan` / `admin` roles (`POST /api/matches/:id/simulate` is admin-only).
- **M2 Live feed & data model:** Monotonic per-match `seq` assigned atomically, Postgres schema with `UNIQUE (match_id, seq)`, exact scoreboard calculation (legal balls only for overs, wides excluded from batter balls faced, byes/leg-byes excluded from bowler runs, run-outs excluded from bowler wickets).
- **M3 Realtime:** `/ws?matchId=<id>&since=<seq>` fan-out tested at **50 concurrent clients < 1 s**, with ordered catch-up replay before live stream and zero gaps/duplicates.
- **M4 Predictions & leaderboard:** `POST /api/matches/:id/predictions` (`0-5`, `6-10`, `11+`), locked once the over begins, unique per `(match, user, innings, over)`, scored on over completion (`10` exact, `3` adjacent), live WS leaderboard updates.
- **M5 Fan chat:** Realtime chat per match, per-user sliding-window rate limit (**5 messages / 10 s → HTTP 429**), and moderation (**HTTP 422** on abusive/spam content before persistence or broadcast).
- **M6 Grounded AI:**
  - Async, non-blocking per-ball commentary generated strictly from ball data JSON.
  - `POST /api/matches/:id/ask` computes exact stats deterministically first, rejects unsupported questions, and enforces a numeric guardrail so unverified numbers can never reach the user.
- **M7 Product quality:** Responsive mobile-first UI, native `<dialog>` auth modal, accessible scrollable tabs with keyboard arrow support, `aria-live` score & chat regions, loading/empty/error states.

### Good to Have (G1–G2) & Bonus
- **G1 Multi-instance WS scaling:** Redis pub/sub adapter (`REDIS_URL`) connecting 2+ API/WS instances cleanly (falls back to in-process pub/sub when unset).
- **G2 AI innings summary:** 3-highlight grounded summary generated automatically when each innings finishes (`GET /api/matches/:id/summary` + live WS event).
- **Bonus:**
  - Browser push notification toggle for wickets.
  - Offline PWA (`manifest.webmanifest`, `sw.js`, and `localStorage` scorecard cache).
  - Voice input for "Ask the match" via Web Speech API.

## API Contract

| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | `{ "status": "ok" }` |
| `POST` | `/api/auth/signup` | Public | `{ email, password, name }` → `{ token, user }` |
| `POST` | `/api/auth/login` | Public | `{ email, password }` → `{ token, user }` |
| `GET` | `/api/auth/me` | Bearer | Current user |
| `GET` | `/api/matches` | Public | List matches with live scoreboard |
| `GET` | `/api/matches/:id` | Public | Single match + scoreboard |
| `GET` | `/api/matches/:id/balls?since=<seq>` | Public | `{ "balls": [...] }` after `seq` |
| `WS` | `/ws?matchId=<id>&since=<seq>` | Public | Live stream (`type: "ball"` with increasing `seq`) |
| `POST` | `/api/matches/:id/predictions` | Bearer | `{ innings, over, bucket }` |
| `GET` | `/api/matches/:id/predictions/me` | Bearer | Logged-in fan's predictions |
| `GET` | `/api/matches/:id/leaderboard` | Public | Live prediction leaderboard |
| `GET` | `/api/matches/:id/chat` | Public | Recent chat history |
| `POST` | `/api/matches/:id/chat` | Bearer | `{ text }` (429 rate limit, 422 moderation) |
| `POST` | `/api/matches/:id/ask` | Public | `{ question }` → `{ "answer": "..." }` |
| `GET` | `/api/matches/:id/summary` | Public | 3-highlight innings summaries |
| `POST` | `/api/matches/:id/simulate` | Admin | `{ action: "step"\|"start"\|"stop"\|"reset", count? }` |

## Quickstart

```bash
npm install
cp .env.example .env

# Option A: Zero-dependency local dev (in-memory store + in-process pub/sub)
npm run dev:api
npm run dev:web

# Option B: Full Postgres + Redis persistence/scaling
docker compose up -d
# Set DB_DRIVER=postgres in .env, then:
npm run migrate
npm run dev:api
npm run dev:web
```

Build, typecheck, and run all tests:

```bash
npm run build
npm run typecheck
npm test
```

Set `GEMINI_API_KEY` in `.env` to enable live Gemini commentary, moderation, Q&A phrasing, and innings summaries. When unset, deterministic grounded fallbacks keep all endpoints functional.

## Walkthrough Notes

1. **How does a reconnecting fan get missed balls without gaps or duplicates?**
   - On connect to `/ws?matchId=<id>&since=<seq>`, `WsHub` registers the socket in `replaying` mode **before** awaiting the DB query.
   - Any live ball broadcast while the DB read is in flight is appended to a per-client `buffer`.
   - Missed balls (`seq > since`) are streamed strictly in ascending `seq` order, updating `client.lastSentSeq`.
   - The hub then drains `client.buffer`, dropping any event with `seq <= client.lastSentSeq`, and switches the socket to `live` mode. On a looped `demo` match reset (`type: "reset"`), `lastSentSeq` resets to `0`.

2. **How do we stop the AI from inventing stats?**
   - **Never ask the LLM to compute cricket math.** All runs, wickets, overs, run rates, strike rates, economies, extras, top scorer, and leading wicket-taker are computed deterministically from stored balls first.
   - Unanswerable topics (weather, toss, umpires, career stats, future predictions) are refused before calling the LLM.
   - When the LLM *is* called (commentary, Q&A, innings summary), a **numeric grounding guardrail** extracts every number from the generated text and verifies it appears in the source fact sheet; if an unverified number appears, the response falls back to the deterministic verified text.

3. **What breaks first at 100,000 concurrent fans — and how do we scale past it?**
   - **First bottleneck:** Single Node.js process file descriptors/memory/event loop broadcasting JSON to 100k WebSocket sockets, plus DB read amplification if all 100k fans reconnect at once after a brief blip.
   - **Mitigations:**
     1. Run multiple stateless WS edge nodes behind an L7 load balancer using the Redis pub/sub adapter (already implemented for `G1`), keeping per-room payload serialization once per ball per node.
     2. Cache recent ball history (`last N balls` / full replay window) in Redis or a CDN-cached HTTP endpoint so reconnecting herds don't hammer Postgres.
     3. Coalesce replay bursts with jittered exponential backoff on the client (`useMatchStream.ts`) and read replicas for historical queries.
     4. Move chat/prediction writes to Redis Streams / queues if write spikes hit Postgres connection pools.
