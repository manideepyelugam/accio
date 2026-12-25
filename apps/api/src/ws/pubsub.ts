import type {
  BallWsMessage,
  ChatWsMessage,
  CommentaryWsMessage,
  InningsSummaryWsMessage,
  LeaderboardWsMessage,
  MatchResetWsMessage,
} from "@krikbuzz/shared";
import { Redis } from "ioredis";

export type MatchBroadcastMessage =
  | BallWsMessage
  | MatchResetWsMessage
  | CommentaryWsMessage
  | ChatWsMessage
  | LeaderboardWsMessage
  | InningsSummaryWsMessage;

export interface MatchPubSub {
  publish(message: MatchBroadcastMessage): Promise<void>;
  subscribe(handler: (message: MatchBroadcastMessage) => void): () => void;
  close(): Promise<void>;
}

/**
 * Single-instance in-process pub/sub fallback when REDIS_URL is not configured.
 */
export class InProcessPubSub implements MatchPubSub {
  private handlers = new Set<(message: MatchBroadcastMessage) => void>();

  async publish(message: MatchBroadcastMessage): Promise<void> {
    for (const handler of this.handlers) {
      handler(message);
    }
  }

  subscribe(handler: (message: MatchBroadcastMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.handlers.clear();
  }
}

const DEFAULT_CHANNEL = "krikbuzz:match-events";

/**
 * Redis-backed pub/sub adapter for scaling the WebSocket hub across multiple
 * API instances (G1). Uses separate publisher and subscriber connections as
 * required by Redis RESP pub/sub mode.
 */
export class RedisPubSub implements MatchPubSub {
  private readonly pub: Redis;
  private readonly sub: Redis;
  private readonly handlers = new Set<(message: MatchBroadcastMessage) => void>();
  private readonly ready: Promise<void>;

  constructor(
    redisUrl: string,
    private readonly channel: string = DEFAULT_CHANNEL
  ) {
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });
    this.sub = new Redis(redisUrl, { maxRetriesPerRequest: 3 });

    this.sub.on("message", (incomingChannel: string, raw: string) => {
      if (incomingChannel !== this.channel) return;
      try {
        const parsed = JSON.parse(raw) as MatchBroadcastMessage;
        for (const handler of this.handlers) {
          handler(parsed);
        }
      } catch (err) {
        console.error("[pubsub] Failed to parse Redis message:", err);
      }
    });

    this.pub.on("error", (err: unknown) => {
      console.error("[pubsub] Redis publisher error:", err);
    });
    this.sub.on("error", (err: unknown) => {
      console.error("[pubsub] Redis subscriber error:", err);
    });

    this.ready = this.sub.subscribe(this.channel).then(() => undefined);
  }

  async waitUntilReady(): Promise<void> {
    await this.ready;
  }

  async publish(message: MatchBroadcastMessage): Promise<void> {
    await this.pub.publish(this.channel, JSON.stringify(message));
  }

  subscribe(handler: (message: MatchBroadcastMessage) => void): () => void {
    this.handlers.add(handler);
    return () => {
      this.handlers.delete(handler);
    };
  }

  async close(): Promise<void> {
    this.handlers.clear();
    await Promise.allSettled([
      this.sub.unsubscribe(this.channel),
      this.sub.quit(),
      this.pub.quit(),
    ]);
  }
}

export async function createMatchPubSub(
  redisUrl?: string
): Promise<{ pubsub: MatchPubSub; driver: "redis" | "memory" }> {
  if (redisUrl && redisUrl.trim().length > 0) {
    const redisPubSub = new RedisPubSub(redisUrl.trim());
    await redisPubSub.waitUntilReady();
    return { pubsub: redisPubSub, driver: "redis" };
  }
  return { pubsub: new InProcessPubSub(), driver: "memory" };
}
