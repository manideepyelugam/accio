import type http from "node:http";
import { URL } from "node:url";
import { computeScoreboard, type BallWsMessage, type PongWsMessage } from "@krikbuzz/shared";
import { WebSocket, WebSocketServer } from "ws";
import type { Store } from "../db/index.js";
import type { MatchEventBus } from "../events.js";
import type { MatchBroadcastMessage, MatchPubSub } from "./pubsub.js";

interface ClientState {
  ws: WebSocket;
  matchId: string;
  mode: "replaying" | "live";
  lastSentSeq: number;
  buffer: MatchBroadcastMessage[];
  isAlive: boolean;
}

export interface WsHubOptions {
  server: http.Server;
  store: Store;
  eventBus: MatchEventBus;
  pubsub: MatchPubSub;
  path?: string;
  heartbeatIntervalMs?: number;
}

export class WsHub {
  private readonly wss: WebSocketServer;
  private readonly rooms = new Map<string, Set<ClientState>>();
  private readonly unsubscribers: Array<() => void> = [];
  private readonly heartbeatTimer: NodeJS.Timeout;
  private readonly store: Store;
  private readonly pubsub: MatchPubSub;
  private readonly path: string;

  constructor(options: WsHubOptions) {
    this.store = options.store;
    this.pubsub = options.pubsub;
    this.path = options.path ?? "/ws";

    this.wss = new WebSocketServer({
      server: options.server,
      path: this.path,
    });

    this.wss.on("connection", (ws, req) => {
      void this.handleConnection(ws, req);
    });

    // Forward local domain events onto the pub/sub bus so every API instance
    // (including this one) fans out via a single ordered delivery path.
    this.unsubscribers.push(
      options.eventBus.onBall(({ matchId, ball, scoreboard }) => {
        const msg: BallWsMessage = {
          type: "ball",
          seq: ball.seq,
          matchId,
          ball,
          scoreboard,
        };
        void this.pubsub.publish(msg).catch((err) => {
          console.error("[ws] Failed to publish ball event:", err);
        });
      })
    );

    this.unsubscribers.push(
      options.eventBus.onMatchReset(({ matchId, match, scoreboard }) => {
        void this.pubsub
          .publish({
            type: "reset",
            matchId,
            match,
            scoreboard,
          })
          .catch((err) => {
            console.error("[ws] Failed to publish reset event:", err);
          });
      })
    );

    this.unsubscribers.push(
      options.eventBus.onCommentary(({ matchId, seq, commentary }) => {
        void this.pubsub
          .publish({
            type: "commentary",
            matchId,
            seq,
            commentary,
          })
          .catch((err) => {
            console.error("[ws] Failed to publish commentary event:", err);
          });
      })
    );

    this.unsubscribers.push(
      options.eventBus.onChat(({ matchId, message }) => {
        void this.pubsub
          .publish({
            type: "chat",
            matchId,
            message,
          })
          .catch((err) => {
            console.error("[ws] Failed to publish chat event:", err);
          });
      })
    );

    this.unsubscribers.push(
      options.eventBus.onLeaderboard(({ matchId, innings, over, leaderboard }) => {
        void this.pubsub
          .publish({
            type: "leaderboard",
            matchId,
            innings,
            over,
            leaderboard,
          })
          .catch((err) => {
            console.error("[ws] Failed to publish leaderboard event:", err);
          });
      })
    );

    this.unsubscribers.push(
      options.eventBus.onInningsSummary(({ matchId, summary }) => {
        void this.pubsub
          .publish({
            type: "innings_summary",
            matchId,
            summary,
          })
          .catch((err) => {
            console.error("[ws] Failed to publish innings summary event:", err);
          });
      })
    );

    this.unsubscribers.push(
      this.pubsub.subscribe((message) => {
        this.broadcastToRoom(message);
      })
    );

    const heartbeatMs = options.heartbeatIntervalMs ?? 30_000;
    this.heartbeatTimer = setInterval(() => {
      this.pruneDeadClients();
    }, heartbeatMs);
    this.heartbeatTimer.unref?.();
  }

  getClientCount(matchId?: string): number {
    if (matchId) {
      return this.rooms.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const room of this.rooms.values()) {
      total += room.size;
    }
    return total;
  }

  async close(): Promise<void> {
    clearInterval(this.heartbeatTimer);
    for (const unsub of this.unsubscribers) {
      unsub();
    }
    this.unsubscribers.length = 0;

    for (const room of this.rooms.values()) {
      for (const client of room) {
        client.ws.terminate();
      }
    }
    this.rooms.clear();

    await new Promise<void>((resolve, reject) => {
      this.wss.close((err) => (err ? reject(err) : resolve()));
    });
  }

  private parseParams(reqUrl: string | undefined): {
    matchId: string;
    sinceSeq: number;
  } | { error: string } {
    let url: URL;
    try {
      url = new URL(reqUrl ?? this.path, "http://localhost");
    } catch {
      return { error: "Invalid WebSocket URL" };
    }

    const matchId = url.searchParams.get("matchId")?.trim();
    if (!matchId) {
      return { error: "Query param 'matchId' is required" };
    }

    const rawSince = url.searchParams.get("since");
    let sinceSeq = 0;
    if (rawSince !== null && rawSince.trim() !== "") {
      const parsed = Number(rawSince);
      if (!Number.isInteger(parsed) || parsed < 0) {
        return { error: "Query param 'since' must be a non-negative integer" };
      }
      sinceSeq = parsed;
    }

    return { matchId, sinceSeq };
  }

  private async handleConnection(
    ws: WebSocket,
    req: http.IncomingMessage
  ): Promise<void> {
    const params = this.parseParams(req.url);
    if ("error" in params) {
      ws.close(1008, params.error);
      return;
    }

    const { matchId, sinceSeq } = params;

    // Register client in replaying mode BEFORE awaiting storage so any live
    // ball emitted during the DB query is captured in client.buffer.
    const client: ClientState = {
      ws,
      matchId,
      mode: "replaying",
      lastSentSeq: sinceSeq,
      buffer: [],
      isAlive: true,
    };
    this.addClient(client);

    ws.on("pong", () => {
      client.isAlive = true;
    });

    ws.on("message", (raw) => {
      this.handleClientMessage(client, raw);
    });

    ws.on("close", () => {
      this.removeClient(client);
    });

    ws.on("error", () => {
      this.removeClient(client);
    });

    try {
      const match = await this.store.getMatch(matchId);
      if (!match) {
        this.removeClient(client);
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1008, "Match not found");
        }
        return;
      }

      const allBalls = await this.store.getAllBalls(matchId);
      if (ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      const scoreboard = computeScoreboard(match, allBalls);
      const missed = allBalls
        .filter((b) => b.seq > sinceSeq)
        .sort((a, b) => a.seq - b.seq);

      for (const ball of missed) {
        const msg: BallWsMessage = {
          type: "ball",
          seq: ball.seq,
          matchId,
          ball,
          scoreboard,
        };
        if (!this.sendJson(client.ws, JSON.stringify(msg))) {
          this.removeClient(client);
          return;
        }
        client.lastSentSeq = ball.seq;
      }

      // Drain any live events buffered while replay ran, deduplicating by seq.
      const pending = client.buffer;
      client.buffer = [];
      for (const msg of pending) {
        if (!this.deliverToClient(client, msg, JSON.stringify(msg))) {
          this.removeClient(client);
          return;
        }
      }

      client.mode = "live";
    } catch (err) {
      console.error(`[ws] Replay failed for match "${matchId}":`, err);
      this.removeClient(client);
      if (ws.readyState === WebSocket.OPEN) {
        ws.close(1011, "Failed to replay missed balls");
      }
    }
  }

  private handleClientMessage(client: ClientState, raw: WebSocket.RawData): void {
    try {
      const text = raw.toString();
      const parsed = JSON.parse(text) as { type?: string };
      if (parsed.type === "ping") {
        const pong: PongWsMessage = { type: "pong", ts: Date.now() };
        this.sendJson(client.ws, JSON.stringify(pong));
      }
    } catch {
      // Ignore malformed client messages
    }
  }

  private broadcastToRoom(message: MatchBroadcastMessage): void {
    const room = this.rooms.get(message.matchId);
    if (!room || room.size === 0) return;

    // Serialize once per room rather than once per connected fan.
    const serialized = JSON.stringify(message);

    for (const client of Array.from(room)) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }
      if (client.mode === "replaying") {
        client.buffer.push(message);
        continue;
      }
      if (!this.deliverToClient(client, message, serialized)) {
        this.removeClient(client);
      }
    }
  }

  private deliverToClient(
    client: ClientState,
    message: MatchBroadcastMessage,
    serialized: string
  ): boolean {
    if (message.type === "reset") {
      const ok = this.sendJson(client.ws, serialized);
      if (ok) {
        client.lastSentSeq = 0;
      }
      return ok;
    }

    if (message.type !== "ball") {
      return this.sendJson(client.ws, serialized);
    }

    if (message.seq <= client.lastSentSeq) {
      return true;
    }
    const ok = this.sendJson(client.ws, serialized);
    if (ok) {
      client.lastSentSeq = message.seq;
    }
    return ok;
  }

  private sendJson(ws: WebSocket, payload: string): boolean {
    if (ws.readyState !== WebSocket.OPEN) return false;
    try {
      ws.send(payload);
      return true;
    } catch {
      return false;
    }
  }

  private addClient(client: ClientState): void {
    let room = this.rooms.get(client.matchId);
    if (!room) {
      room = new Set();
      this.rooms.set(client.matchId, room);
    }
    room.add(client);
  }

  private removeClient(client: ClientState): void {
    const room = this.rooms.get(client.matchId);
    if (!room) return;
    room.delete(client);
    if (room.size === 0) {
      this.rooms.delete(client.matchId);
    }
  }

  private pruneDeadClients(): void {
    for (const room of this.rooms.values()) {
      for (const client of Array.from(room)) {
        if (!client.isAlive) {
          this.removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          this.removeClient(client);
          client.ws.terminate();
        }
      }
    }
  }
}
