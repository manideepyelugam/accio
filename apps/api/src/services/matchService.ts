import { computeScoreboard, type Ball, type Match, type MatchWithScore, type Scoreboard } from "@krikbuzz/shared";
import type { Store } from "../db/index.js";

export class MatchService {
  constructor(private readonly store: Store) {}

  async listMatchesWithScore(): Promise<MatchWithScore[]> {
    const matches = await this.store.listMatches();
    const results: MatchWithScore[] = [];
    for (const match of matches) {
      const balls = await this.store.getAllBalls(match.id);
      const scoreboard = computeScoreboard(match, balls);
      results.push({ ...match, scoreboard });
    }
    return results;
  }

  async getMatchWithScore(
    matchId: string
  ): Promise<{ match: Match; scoreboard: Scoreboard; balls: Ball[] } | null> {
    const match = await this.store.getMatch(matchId);
    if (!match) return null;
    const balls = await this.store.getAllBalls(matchId);
    const scoreboard = computeScoreboard(match, balls);
    return { match, scoreboard, balls };
  }

  async getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[] | null> {
    const match = await this.store.getMatch(matchId);
    if (!match) return null;
    return this.store.getBallsSince(matchId, sinceSeq);
  }
}
