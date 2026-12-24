import type { Ball, Match } from "@krikbuzz/shared";
import {
  DuplicateEmailError,
  type AppendBallInput,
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
}
