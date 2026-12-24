import { EventEmitter } from "node:events";
import type { Ball, Match, Scoreboard } from "@krikbuzz/shared";

export interface BallAppendedEvent {
  matchId: string;
  ball: Ball;
  scoreboard: Scoreboard;
}

export interface MatchResetEvent {
  matchId: string;
  match: Match;
  scoreboard: Scoreboard;
}

export class MatchEventBus extends EventEmitter {
  emitBall(payload: BallAppendedEvent): void {
    this.emit("ball", payload);
  }

  onBall(listener: (payload: BallAppendedEvent) => void): () => void {
    this.on("ball", listener);
    return () => this.off("ball", listener);
  }

  emitMatchReset(payload: MatchResetEvent): void {
    this.emit("match:reset", payload);
  }

  onMatchReset(listener: (payload: MatchResetEvent) => void): () => void {
    this.on("match:reset", listener);
    return () => this.off("match:reset", listener);
  }
}
