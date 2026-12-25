import type {
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  Match,
  Prediction,
} from "@krikbuzz/shared";
import {
  DuplicateEmailError,
  DuplicatePredictionError,
  type AppendBallInput,
  type CreateChatMessageInput,
  type CreatePredictionInput,
  type CreateUserInput,
  type Store,
  type UpsertMatchInput,
  type UserRecord,
} from "./store.js";

export class MemoryStore implements Store {
  private usersById = new Map<string, UserRecord>();
  private userIdByEmail = new Map<string, string>();
  private matchesById = new Map<string, Match>();
  private nextSeqByMatch = new Map<string, number>();
  private ballsByMatch = new Map<string, Ball[]>();
  private predictionsByMatch = new Map<string, Prediction[]>();
  private chatByMatch = new Map<string, ChatMessage[]>();
  private summariesByMatch = new Map<string, Map<number, InningsSummary>>();

  async init(): Promise<void> {
    // No external setup needed
  }

  async close(): Promise<void> {
    // Nothing to release
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    const normalizedEmail = input.email.trim().toLowerCase();
    if (this.userIdByEmail.has(normalizedEmail)) {
      throw new DuplicateEmailError(normalizedEmail);
    }
    const record: UserRecord = {
      id: input.id,
      email: normalizedEmail,
      passwordHash: input.passwordHash,
      name: input.name.trim(),
      role: input.role,
      createdAt: new Date().toISOString(),
    };
    this.usersById.set(record.id, record);
    this.userIdByEmail.set(normalizedEmail, record.id);
    return { ...record };
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const id = this.userIdByEmail.get(email.trim().toLowerCase());
    if (!id) return null;
    const user = this.usersById.get(id);
    return user ? { ...user } : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const user = this.usersById.get(id);
    return user ? { ...user } : null;
  }

  async upsertMatch(input: UpsertMatchInput): Promise<Match> {
    const existing = this.matchesById.get(input.id);
    const now = new Date().toISOString();
    if (existing) {
      const updated: Match = {
        ...existing,
        title: input.title,
        shortName: input.shortName,
        teamA: input.teamA,
        teamB: input.teamB,
        oversLimit: input.oversLimit,
        status: input.status,
        currentInnings: input.currentInnings ?? existing.currentInnings,
        updatedAt: now,
      };
      this.matchesById.set(updated.id, updated);
      return { ...updated };
    }

    const match: Match = {
      id: input.id,
      title: input.title,
      shortName: input.shortName,
      teamA: input.teamA,
      teamB: input.teamB,
      oversLimit: input.oversLimit,
      status: input.status,
      currentInnings: input.currentInnings ?? 1,
      loopCount: 0,
      createdAt: now,
      updatedAt: now,
    };
    this.matchesById.set(match.id, match);
    this.nextSeqByMatch.set(match.id, 1);
    this.ballsByMatch.set(match.id, []);
    return { ...match };
  }

  async listMatches(): Promise<Match[]> {
    return Array.from(this.matchesById.values())
      .map((m) => ({ ...m }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async getMatch(id: string): Promise<Match | null> {
    const match = this.matchesById.get(id);
    return match ? { ...match } : null;
  }

  async updateMatchState(
    id: string,
    patch: Partial<Pick<Match, "status" | "currentInnings" | "loopCount">>
  ): Promise<Match | null> {
    const existing = this.matchesById.get(id);
    if (!existing) return null;
    const updated: Match = {
      ...existing,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    this.matchesById.set(id, updated);
    return { ...updated };
  }

  async appendBall(input: AppendBallInput): Promise<Ball> {
    if (!this.matchesById.has(input.matchId)) {
      throw new Error(`Match not found: ${input.matchId}`);
    }
    const seq = this.nextSeqByMatch.get(input.matchId) ?? 1;
    this.nextSeqByMatch.set(input.matchId, seq + 1);

    const ball: Ball = {
      ...input,
      seq,
      createdAt: new Date().toISOString(),
    };
    const list = this.ballsByMatch.get(input.matchId) ?? [];
    list.push(ball);
    this.ballsByMatch.set(input.matchId, list);
    return { ...ball };
  }

  async getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]> {
    const list = this.ballsByMatch.get(matchId) ?? [];
    return list.filter((b) => b.seq > sinceSeq).map((b) => ({ ...b }));
  }

  async getAllBalls(matchId: string): Promise<Ball[]> {
    const list = this.ballsByMatch.get(matchId) ?? [];
    return list.map((b) => ({ ...b }));
  }

  async resetMatchBalls(matchId: string, incrementLoop: boolean): Promise<Match> {
    const match = this.matchesById.get(matchId);
    if (!match) {
      throw new Error(`Match not found: ${matchId}`);
    }
    this.ballsByMatch.set(matchId, []);
    this.nextSeqByMatch.set(matchId, 1);
    this.summariesByMatch.delete(matchId);
    // Clear unscored predictions for the old loop so fans can predict again in the new demo loop
    const preds = this.predictionsByMatch.get(matchId);
    if (preds) {
      this.predictionsByMatch.set(
        matchId,
        preds.filter((p) => p.pointsAwarded !== null)
      );
    }
    const updated: Match = {
      ...match,
      currentInnings: 1,
      status: "live",
      loopCount: incrementLoop ? match.loopCount + 1 : match.loopCount,
      updatedAt: new Date().toISOString(),
    };
    this.matchesById.set(matchId, updated);
    return { ...updated };
  }

  async updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string
  ): Promise<Ball | null> {
    const list = this.ballsByMatch.get(matchId);
    if (!list) return null;
    const ball = list.find((b) => b.seq === seq);
    if (!ball) return null;
    ball.commentary = commentary;
    return { ...ball };
  }

  async createPrediction(input: CreatePredictionInput): Promise<Prediction> {
    if (!this.matchesById.has(input.matchId)) {
      throw new Error(`Match not found: ${input.matchId}`);
    }
    const list = this.predictionsByMatch.get(input.matchId) ?? [];
    const exists = list.some(
      (p) =>
        p.userId === input.userId &&
        p.innings === input.innings &&
        p.overNumber === input.overNumber &&
        p.pointsAwarded === null
    );
    // Check uniqueness across all predictions in the current active set too
    const exactExists = list.some(
      (p) =>
        p.userId === input.userId &&
        p.innings === input.innings &&
        p.overNumber === input.overNumber
    );
    if (exists || exactExists) {
      throw new DuplicatePredictionError();
    }

    const prediction: Prediction = {
      id: input.id,
      matchId: input.matchId,
      userId: input.userId,
      innings: input.innings,
      overNumber: input.overNumber,
      bucket: input.bucket,
      pointsAwarded: null,
      createdAt: new Date().toISOString(),
    };
    list.push(prediction);
    this.predictionsByMatch.set(input.matchId, list);
    return { ...prediction };
  }

  async getUnscoredPredictionsForOver(
    matchId: string,
    innings: number,
    overNumber: number
  ): Promise<Prediction[]> {
    const list = this.predictionsByMatch.get(matchId) ?? [];
    return list
      .filter(
        (p) =>
          p.innings === innings &&
          p.overNumber === overNumber &&
          p.pointsAwarded === null
      )
      .map((p) => ({ ...p }));
  }

  async getPredictionsByUser(
    matchId: string,
    userId: string
  ): Promise<Prediction[]> {
    const list = this.predictionsByMatch.get(matchId) ?? [];
    return list.filter((p) => p.userId === userId).map((p) => ({ ...p }));
  }

  async setPredictionPoints(predictionId: string, points: number): Promise<void> {
    for (const list of this.predictionsByMatch.values()) {
      const found = list.find((p) => p.id === predictionId);
      if (found) {
        found.pointsAwarded = points;
        return;
      }
    }
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const list = this.predictionsByMatch.get(matchId) ?? [];
    const byUser = new Map<
      string,
      Omit<LeaderboardEntry, "rank">
    >();

    for (const p of list) {
      let entry = byUser.get(p.userId);
      if (!entry) {
        const user = this.usersById.get(p.userId);
        entry = {
          userId: p.userId,
          userName: user?.name ?? "Fan",
          points: 0,
          correctPredictions: 0,
          adjacentPredictions: 0,
          totalPredictions: 0,
        };
        byUser.set(p.userId, entry);
      }
      entry.totalPredictions += 1;
      if (p.pointsAwarded !== null) {
        entry.points += p.pointsAwarded;
        if (p.pointsAwarded === 10) entry.correctPredictions += 1;
        else if (p.pointsAwarded === 3) entry.adjacentPredictions += 1;
      }
    }

    return Array.from(byUser.values())
      .sort((a, b) => {
        if (b.points !== a.points) return b.points - a.points;
        if (b.correctPredictions !== a.correctPredictions) {
          return b.correctPredictions - a.correctPredictions;
        }
        return a.userName.localeCompare(b.userName);
      })
      .map((entry, idx) => ({ rank: idx + 1, ...entry }));
  }

  async createChatMessage(input: CreateChatMessageInput): Promise<ChatMessage> {
    if (!this.matchesById.has(input.matchId)) {
      throw new Error(`Match not found: ${input.matchId}`);
    }
    const msg: ChatMessage = {
      ...input,
      createdAt: new Date().toISOString(),
    };
    const list = this.chatByMatch.get(input.matchId) ?? [];
    list.push(msg);
    // Keep last 500 messages in memory per match
    if (list.length > 500) {
      list.splice(0, list.length - 500);
    }
    this.chatByMatch.set(input.matchId, list);
    return { ...msg };
  }

  async listChatMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
    const list = this.chatByMatch.get(matchId) ?? [];
    const safeLimit = Math.max(1, Math.min(200, limit));
    return list.slice(-safeLimit).map((m) => ({ ...m }));
  }

  async saveInningsSummary(summary: InningsSummary): Promise<InningsSummary> {
    let byInn = this.summariesByMatch.get(summary.matchId);
    if (!byInn) {
      byInn = new Map();
      this.summariesByMatch.set(summary.matchId, byInn);
    }
    const copy: InningsSummary = {
      ...summary,
      highlights: [...summary.highlights],
    };
    byInn.set(summary.innings, copy);
    return copy;
  }

  async getInningsSummaries(matchId: string): Promise<InningsSummary[]> {
    const byInn = this.summariesByMatch.get(matchId);
    if (!byInn) return [];
    return Array.from(byInn.values())
      .sort((a, b) => a.innings - b.innings)
      .map((s) => ({ ...s, highlights: [...s.highlights] }));
  }
}
