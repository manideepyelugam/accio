# Krikbuzz Live — Architecture

This document describes the system architecture, data model, realtime replay protocol, AI grounding pipeline, trade-offs, and scaling plan for **Krikbuzz Live**.

## 1. System Diagram

```mermaid
flowchart LR
  Sim["Ball Simulator\n(always-live demo match)"] --> Store["Store Interface\n(Postgres / Memory)"]
  Sim --> Bus["MatchEventBus\n(in-process domain events)"]

  API["Express REST API\n(Auth · Matches · Predictions · Chat · Ask · Simulate)"] --> Store
  API --> Bus

  Bus --> Pred["PredictionService\n(over lock + 10/3 scoring)"]
  Pred --> Store
  Pred --> Bus

  Bus --> AI["AiService (non-blocking)\n(Commentary · Innings Summary · Guardrails)"]
  AI --> LLM["Gemini REST API\n(optional; deterministic fallback)"]
  AI --> Store
  AI --> Bus

  Bus --> PubSub["MatchPubSub Adapter\n(Redis Pub/Sub / In-Process)"]
  PubSub --> WS1["WsHub Instance 1\n(/ws?matchId&since)"]
  PubSub --> WS2["WsHub Instance 2\n(/ws?matchId&since)"]

  Web["React + Vite PWA\n(Mobile-First Client + SW Cache)"] <-->|"REST (Bearer JWT)"| API
  Web <-->|"WebSocket /ws"| WS1
  Web <-->|"WebSocket /ws"| WS2
```

### Key Boundaries
- **`packages/shared`:** Single source of truth for API/WS TypeScript contracts, exact scoreboard math (`computeScoreboard`, `formatOvers`, `calculateRunRate`), and prediction bucket scoring (`scorePrediction`).
- **`apps/api`:** Stateless Express HTTP API + `ws` WebSocket hub + `BallSimulator` + `AiService` + `PredictionService`. All persistence goes through the `Store` interface (`PostgresStore` or `MemoryStore`), and all fan-out goes through `MatchPubSub` (`RedisPubSub` or `InProcessPubSub`).
- **`apps/web`:** Mobile-first React + Vite PWA with auto-reconnecting WebSocket client (`useMatchStream`), offline scorecard caching (`sw.js` + `localStorage`), wicket notification toggle, and Web Speech API voice input for "Ask the match".

## 2. Reconnect Catch-Up Replay Protocol

When a fan drops off the network and reconnects with `/ws?matchId=<id>&since=<lastSeq>`, the hub guarantees **no missed balls, strict ascending `seq` order, and zero duplicates**:

```mermaid
sequenceDiagram
  participant C as Web Client
  participant WS as WsHub
  participant DB as Store (Postgres/Memory)
  participant PS as MatchPubSub (Redis)

  C->>WS: Connect /ws?matchId=demo&since=3
  Note over WS: Add client to room in mode="replaying"\nlastSentSeq=3, buffer=[]
  par DB read in flight
    WS->>DB: getAllBalls("demo")
  and Live event arrives
    PS-->>WS: ball seq=8
    Note over WS: mode=="replaying" → append seq=8 to client.buffer
  end
  DB-->>WS: balls [1..7]
  WS->>C: Replay ball seq=4, 5, 6, 7 (lastSentSeq=7)
  Note over WS: Drain buffer: deliver seq > lastSentSeq (sends 8, drops dupes)
  WS->>C: Buffered ball seq=8 (lastSentSeq=8)
  Note over WS: Switch client.mode = "live"
  PS-->>WS: ball seq=9
  WS->>C: Live ball seq=9 (lastSentSeq=9)
```

- Every broadcast is serialized **once per room** (`JSON.stringify`) rather than once per connected socket.
- On `demo` match loop rollover, the simulator emits `type: "reset"`, which instructs `WsHub` to reset `client.lastSentSeq = 0` so the next loop's `seq: 1` is delivered normally.

## 3. Data Model

Postgres schema defined in [001_init.sql](file:///Users/manideepyelugam/Desktop/accio/apps/api/src/db/migrations/001_init.sql):

```mermaid
erDiagram
  users ||--o{ predictions : submits
  users ||--o{ chat_messages : posts
  matches ||--o{ balls : contains
  matches ||--o{ predictions : tracks
  matches ||--o{ chat_messages : hosts
  matches ||--o{ innings_summaries : summarizes

  users {
    text id PK
    text email UK
    text password_hash
    text name
    text role "fan | admin"
    timestamptz created_at
  }

  matches {
    text id PK
    text title
    text short_name
    text team_a
    text team_b
    int overs_limit
    text status "upcoming | live | completed"
    int current_innings "1 | 2"
    int next_seq "atomic seq counter"
    int loop_count
    timestamptz created_at
    timestamptz updated_at
  }

  balls {
    text id PK
    text match_id FK
    int seq "UNIQUE(match_id, seq)"
    int innings "1 | 2"
    int over_number "0-indexed"
    int ball_in_over
    boolean is_legal
    text batsman
    text bowler
    int runs_batter
    int runs_extras
    text extra_type "wide|noball|bye|legbye"
    int total_runs
    boolean is_wicket
    text wicket_kind
    text dismissed_player
    text commentary "async AI update"
    timestamptz created_at
  }

  predictions {
    text id PK
    text match_id FK
    text user_id FK
    int innings "1 | 2"
    int over_number "1-indexed"
    text bucket "0-5|6-10|11+"
    int points_awarded "10 | 3 | 0 | null"
    timestamptz created_at
  }

  chat_messages {
    text id PK
    text match_id FK
    text user_id FK
    text user_name
    text text
    timestamptz created_at
  }

  innings_summaries {
    text match_id PK,FK
    int innings PK
    jsonb highlights "3 grounded highlights"
    timestamptz generated_at
  }
```

### Integrity Constraints
- **`balls`: `UNIQUE (match_id, seq)`** + index `(match_id, seq)` for fast replay queries (`WHERE seq > $since ORDER BY seq ASC`).
- **Atomic sequence allocation:** `PostgresStore.appendBall` runs inside a transaction updating `matches.next_seq = next_seq + 1 RETURNING next_seq - 1` so concurrent writers can never collide or leave gaps.
- **`predictions`: `UNIQUE (match_id, user_id, innings, over_number)`** prevents double predictions server-side even under concurrent requests.
- **`users.role`: `CHECK (role IN ('fan', 'admin'))`**. Public `/api/auth/signup` always assigns `'fan'`.

## 4. AI Grounding & Safety Pipeline

- **Non-blocking commentary (M6a):** `AiService` listens to `eventBus.onBall` and runs asynchronously *after* the raw ball is stored and fanned out over WS. It sends only the single ball JSON to Gemini, rejects any output containing numbers absent from that JSON, and falls back to a deterministic one-liner on timeout/missing key.
- **"Ask the match" (M6b):**
  1. Checks `UNANSWERABLE_PATTERNS` (weather, pitch, umpires, toss, career stats, future predictions) and refuses immediately.
  2. Computes the full verified fact sheet deterministically from stored balls (`computeScoreboard`).
  3. Sends only the fact sheet JSON to Gemini with `temperature: 0`.
  4. **Numeric guardrail:** extracts every number from the LLM response and confirms each exists in the fact sheet JSON; any unverified number falls back to the deterministic verified answer.
- **Chat moderation (M5):** Fast local abuse/spam regex check runs first, followed by Gemini `ALLOW`/`BLOCK` classification when `GEMINI_API_KEY` is configured. Blocked messages return **HTTP 422** before persisting or broadcasting.

## 5. Key Trade-Offs

| Decision | Chosen Approach | Alternative Considered | Why |
| --- | --- | --- | --- |
| WebSocket transport | Native `ws` + custom `WsHub` | Socket.IO | Exact `/ws?matchId=<id>&since=<seq>` contract, minimal overhead, direct control over replay buffer & single-serialization fan-out. |
| Per-match `seq` | Transactional `matches.next_seq` counter | Postgres `SERIAL` or UUID | Strictly gap-free per-match `1, 2, 3...` integers required by replay & tests; avoids cross-match sequence interleaving. |
| Storage abstraction | `Store` interface (`PostgresStore` + `MemoryStore`) | Postgres-only | Full transactional Postgres for production, zero-dependency in-memory mode for fast CI/unit tests and instant local boot. |
| Pub/sub scaling (G1) | `MatchPubSub` (`RedisPubSub` + `InProcessPubSub`) | Single-node EventEmitter | Single event path across publisher & subscriber instances avoids duplicate fan-out while enabling 2+ WS nodes behind a load balancer. |
| Replay scoreboard | Compute current scoreboard once per replay (`O(N)`) | Recompute per replayed ball (`O(N²)`) | Prevents CPU spikes during reconnect storms while keeping every ball's individual fields exact. |
| Chat rate limiting | Per-instance sliding window (5 req / 10 s) | Redis sorted set | Zero extra infra for single-node dev; easily swapped to a Redis Lua script / sorted set when scaling chat writes horizontally. |
| AI grounding | Deterministic stats + numeric guardrail + refusal filter | Open-ended LLM RAG | Guarantees exact cricket math and zero hallucinated stats; deterministic fallback keeps tests deterministic without live API keys. |
| Client modals/tabs | Native `<dialog>` + accessible scrollable tablist | Third-party UI library | Small bundle, built-in keyboard/focus/Esc handling, top-layer rendering, minimal CSS surface. |

## 6. What Breaks First at 100,000 Fans

1. **Single-node WS socket/event-loop fan-out & memory:** One Node process cannot comfortably hold 100k TLS WebSocket connections and push JSON bursts inside 1 s.
   - *Fix:* Scale horizontally across stateless WS edge nodes connected via Redis pub/sub (already implemented in `pubsub.ts`), keeping per-room serialization once per ball.
2. **Reconnect thundering herd on Postgres:** If 100k fans drop for 5 seconds and reconnect simultaneously with `?since=<seq>`, 100k `SELECT * FROM balls` queries will saturate DB connections.
   - *Fix:* Cache the active match's recent ball window in Redis (or serve `/balls?since=<seq>` behind a short-TTL CDN/edge cache), add jittered exponential backoff on reconnect (`useMatchStream.ts`), and offload reads to Postgres replicas.
3. **Write contention on chat & predictions:** Viral wickets spike chat inserts and rate-limit checks.
   - *Fix:* Move chat rate limiting to Redis (`ZREMRANGEBYSCORE` / token bucket), batch-persist chat logs via Redis Streams / queue workers, and keep Postgres pool sizes bounded with PgBouncer.
