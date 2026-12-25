import crypto from "node:crypto";
import {
  scorePrediction,
  type LeaderboardEntry,
  type Prediction,
  type PredictionBucket,
} from "@krikbuzz/shared";
import { DuplicatePredictionError, type Store } from "../db/index.js";
import type { MatchEventBus } from "../events.js";

export class PredictionLockedError extends Error {
  constructor(innings: number, over: number) {
    super(`Predictions for innings ${innings}, over ${over} are locked`);
    this.name = "PredictionLockedError";
  }
}

export class PredictionValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PredictionValidationError";
  }
}

export class PredictionService {
  constructor(
    private readonly store: Store,
    private readonly eventBus: MatchEventBus
  ) {}

  attachScoringListener(): () => void {
    return this.eventBus.onBall(({ matchId, ball, scoreboard }) => {
      void this.maybeScoreCompletedOver(
        matchId,
        ball.innings,
        ball.overNumber,
        ball.isLegal,
        ball.ballInOver,
        scoreboard.innings.find((i) => i.innings === ball.innings)?.wickets ?? 0
      );
    });
  }

  async submitPrediction(input: {
    matchId: string;
    userId: string;
    innings: number;
    over: number;
    bucket: PredictionBucket;
  }): Promise<Prediction> {
    const match = await this.store.getMatch(input.matchId);
    if (!match) {
      throw new PredictionValidationError("Match not found");
    }
    if (input.over < 1 || input.over > match.oversLimit) {
      throw new PredictionValidationError(
        `Over must be between 1 and ${match.oversLimit}`
      );
    }

    // Human-readable 1-indexed over maps to 0-indexed ball.overNumber
    const targetOverNumber = input.over - 1;
    const balls = await this.store.getAllBalls(input.matchId);

    // Lock if match has already moved past this innings
    if (input.innings < match.currentInnings) {
      throw new PredictionLockedError(input.innings, input.over);
    }

    // Lock as soon as any ball in that innings & over has already been bowled
    const overStarted = balls.some(
      (b) => b.innings === input.innings && b.overNumber >= targetOverNumber
    );
    if (overStarted) {
      throw new PredictionLockedError(input.innings, input.over);
    }

    return this.store.createPrediction({
      id: crypto.randomUUID(),
      matchId: input.matchId,
      userId: input.userId,
      innings: input.innings,
      overNumber: input.over,
      bucket: input.bucket,
    });
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    return this.store.getLeaderboard(matchId);
  }

  async getUserPredictions(matchId: string, userId: string): Promise<Prediction[]> {
    return this.store.getPredictionsByUser(matchId, userId);
  }

  async scoreOverIfComplete(
    matchId: string,
    innings: number,
    overOneIndexed: number
  ): Promise<LeaderboardEntry[] | null> {
    const balls = await this.store.getAllBalls(matchId);
    const overZeroIndexed = overOneIndexed - 1;
    const overBalls = balls.filter(
      (b) => b.innings === innings && b.overNumber === overZeroIndexed
    );
    const legalCount = overBalls.filter((b) => b.isLegal).length;
    const totalWicketsInInnings = balls.filter(
      (b) => b.innings === innings && b.isWicket
    ).length;

    if (legalCount < 6 && totalWicketsInInnings < 10) {
      return null;
    }

    const unscored = await this.store.getUnscoredPredictionsForOver(
      matchId,
      innings,
      overOneIndexed
    );
    if (unscored.length === 0) return null;

    const overRuns = overBalls.reduce((sum, b) => sum + b.totalRuns, 0);
    for (const pred of unscored) {
      const pts = scorePrediction(pred.bucket, overRuns);
      await this.store.setPredictionPoints(pred.id, pts);
    }

    const leaderboard = await this.store.getLeaderboard(matchId);
    this.eventBus.emitLeaderboard({
      matchId,
      innings,
      over: overOneIndexed,
      leaderboard,
    });
    return leaderboard;
  }

  private async maybeScoreCompletedOver(
    matchId: string,
    innings: number,
    overZeroIndexed: number,
    isLegal: boolean,
    ballInOver: number,
    inningsWickets: number
  ): Promise<void> {
    try {
      const overComplete = (isLegal && ballInOver === 6) || inningsWickets >= 10;
      if (!overComplete) return;
      await this.scoreOverIfComplete(matchId, innings, overZeroIndexed + 1);
    } catch (err) {
      if (!(err instanceof DuplicatePredictionError)) {
        console.error(`[predictions] Failed scoring ${matchId} inn ${innings} over ${overZeroIndexed + 1}:`, err);
      }
    }
  }
}
