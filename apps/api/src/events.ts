import { EventEmitter } from "node:events";
import type {
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  Match,
  Scoreboard,
} from "@krikbuzz/shared";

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

export interface CommentaryReadyEvent {
  matchId: string;
  seq: number;
  commentary: string;
}

export interface ChatPostedEvent {
  matchId: string;
  message: ChatMessage;
}

export interface LeaderboardUpdatedEvent {
  matchId: string;
  innings: number;
  over: number;
  leaderboard: LeaderboardEntry[];
}

export interface InningsSummaryReadyEvent {
  matchId: string;
  summary: InningsSummary;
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

  emitCommentary(payload: CommentaryReadyEvent): void {
    this.emit("commentary", payload);
  }

  onCommentary(listener: (payload: CommentaryReadyEvent) => void): () => void {
    this.on("commentary", listener);
    return () => this.off("commentary", listener);
  }

  emitChat(payload: ChatPostedEvent): void {
    this.emit("chat", payload);
  }

  onChat(listener: (payload: ChatPostedEvent) => void): () => void {
    this.on("chat", listener);
    return () => this.off("chat", listener);
  }

  emitLeaderboard(payload: LeaderboardUpdatedEvent): void {
    this.emit("leaderboard", payload);
  }

  onLeaderboard(listener: (payload: LeaderboardUpdatedEvent) => void): () => void {
    this.on("leaderboard", listener);
    return () => this.off("leaderboard", listener);
  }

  emitInningsSummary(payload: InningsSummaryReadyEvent): void {
    this.emit("innings_summary", payload);
  }

  onInningsSummary(listener: (payload: InningsSummaryReadyEvent) => void): () => void {
    this.on("innings_summary", listener);
    return () => this.off("innings_summary", listener);
  }
}
