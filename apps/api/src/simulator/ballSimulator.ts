import crypto from "node:crypto";
import { computeScoreboard, type Ball, type Match, type Scoreboard } from "@krikbuzz/shared";
import type { Store } from "../db/index.js";
import type { MatchEventBus } from "../events.js";
import { getRosterForTeam, pickBallOutcome } from "./matchData.js";

interface InningsCreaseState {
  innings: number;
  strikerIndex: number;
  nonStrikerIndex: number;
  nextBatterIndex: number;
  legalBalls: number;
  wickets: number;
}

export interface StepResult {
  match: Match;
  ball: Ball;
  scoreboard: Scoreboard;
  resetOccurred: boolean;
}

export class BallSimulator {
  private timers = new Map<string, NodeJS.Timeout>();
  private inFlight = new Map<string, Promise<unknown>>();
  private creaseState = new Map<string, InningsCreaseState>();

  constructor(
    private readonly store: Store,
    private readonly eventBus: MatchEventBus,
    private readonly rng: () => number = Math.random
  ) {}

  isRunning(matchId: string): boolean {
    return this.timers.has(matchId);
  }

  start(matchId: string, intervalMs: number, loopForever = true): void {
    const safeInterval = Math.min(3000, Math.max(100, intervalMs));
    this.stop(matchId);

    const timer = setInterval(() => {
      void this.stepOnce(matchId, { loopForever }).catch((err) => {
        console.error(`[simulator] Error stepping match "${matchId}":`, err);
      });
    }, safeInterval);
    timer.unref?.();
    this.timers.set(matchId, timer);
  }

  stop(matchId: string): boolean {
    const timer = this.timers.get(matchId);
    if (!timer) return false;
    clearInterval(timer);
    this.timers.delete(matchId);
    return true;
  }

  stopAll(): void {
    for (const matchId of Array.from(this.timers.keys())) {
      this.stop(matchId);
    }
  }

  async reset(matchId: string, incrementLoop = false): Promise<{ match: Match; scoreboard: Scoreboard }> {
    return this.runExclusive(matchId, async () => {
      const match = await this.store.resetMatchBalls(matchId, incrementLoop);
      this.creaseState.delete(matchId);
      const scoreboard = computeScoreboard(match, []);
      this.eventBus.emitMatchReset({ matchId, match, scoreboard });
      return { match, scoreboard };
    });
  }

  async stepOnce(
    matchId: string,
    options: { loopForever?: boolean } = {}
  ): Promise<StepResult | null> {
    const loopForever = options.loopForever ?? matchId === "demo";

    return this.runExclusive(matchId, async () => {
      let match = await this.store.getMatch(matchId);
      if (!match) return null;

      let balls = await this.store.getAllBalls(matchId);
      let scoreboard = computeScoreboard(match, balls);
      let resetOccurred = false;

      // If match already finished, either loop (for demo) or stop.
      if (this.isMatchFinished(match, scoreboard)) {
        if (!loopForever) {
          this.stop(matchId);
          if (match.status !== "completed") {
            match = (await this.store.updateMatchState(matchId, { status: "completed" })) ?? match;
          }
          return null;
        }
        match = await this.store.resetMatchBalls(matchId, true);
        balls = [];
        this.creaseState.delete(matchId);
        scoreboard = computeScoreboard(match, balls);
        this.eventBus.emitMatchReset({ matchId, match, scoreboard });
        resetOccurred = true;
      }

      // Advance from innings 1 to innings 2 if innings 1 is complete.
      if (match.currentInnings === 1) {
        const inn1 = scoreboard.innings.find((i) => i.innings === 1);
        const maxLegalBalls = match.oversLimit * 6;
        if (inn1 && (inn1.legalBalls >= maxLegalBalls || inn1.wickets >= 10)) {
          match = (await this.store.updateMatchState(matchId, { currentInnings: 2, status: "live" })) ?? match;
          this.creaseState.delete(matchId);
        }
      }

      if (match.status === "upcoming") {
        match = (await this.store.updateMatchState(matchId, { status: "live" })) ?? match;
      }

      const currentInnings = match.currentInnings;
      const battingTeam = currentInnings === 1 ? match.teamA : match.teamB;
      const bowlingTeam = currentInnings === 1 ? match.teamB : match.teamA;
      const battingRoster = getRosterForTeam(battingTeam);
      const bowlingRoster = getRosterForTeam(bowlingTeam);

      const crease = this.getOrInitCreaseState(matchId, currentInnings, balls);
      const overNumber = Math.floor(crease.legalBalls / 6);
      const outcome = pickBallOutcome(this.rng);

      const ballInOver = outcome.isLegal
        ? (crease.legalBalls % 6) + 1
        : (crease.legalBalls % 6);

      const batsman = battingRoster.batters[crease.strikerIndex % battingRoster.batters.length];
      const bowler = bowlingRoster.bowlers[overNumber % bowlingRoster.bowlers.length];
      const dismissedPlayer = outcome.isWicket ? batsman : null;

      // For Day 1 commentary stays null; Day 4 populates AI commentary asynchronously.
      const appended = await this.store.appendBall({
        id: crypto.randomUUID(),
        matchId,
        innings: currentInnings,
        overNumber,
        ballInOver,
        isLegal: outcome.isLegal,
        batsman,
        bowler,
        runsBatter: outcome.runsBatter,
        runsExtras: outcome.runsExtras,
        extraType: outcome.extraType,
        totalRuns: outcome.totalRuns,
        isWicket: outcome.isWicket,
        wicketKind: outcome.wicketKind,
        dismissedPlayer,
        commentary: null,
      });

      // Update crease state after delivery.
      if (outcome.isWicket) {
        crease.wickets += 1;
        crease.strikerIndex = Math.min(crease.nextBatterIndex, battingRoster.batters.length - 1);
        crease.nextBatterIndex += 1;
      }
      if (outcome.isLegal) {
        crease.legalBalls += 1;
      }
      if (!outcome.isWicket && outcome.runsBatter % 2 === 1) {
        const tmp = crease.strikerIndex;
        crease.strikerIndex = crease.nonStrikerIndex;
        crease.nonStrikerIndex = tmp;
      }
      if (outcome.isLegal && crease.legalBalls % 6 === 0) {
        const tmp = crease.strikerIndex;
        crease.strikerIndex = crease.nonStrikerIndex;
        crease.nonStrikerIndex = tmp;
      }

      balls.push(appended);
      scoreboard = computeScoreboard(match, balls);

      if (this.isMatchFinished(match, scoreboard) && !loopForever) {
        match = (await this.store.updateMatchState(matchId, { status: "completed" })) ?? match;
        this.stop(matchId);
      }

      this.eventBus.emitBall({ matchId, ball: appended, scoreboard });
      return { match, ball: appended, scoreboard, resetOccurred };
    });
  }

  private isMatchFinished(match: Match, scoreboard: Scoreboard): boolean {
    if (match.currentInnings !== 2) return false;
    return scoreboard.resultText !== null;
  }

  private getOrInitCreaseState(
    matchId: string,
    innings: number,
    existingBalls: Ball[]
  ): InningsCreaseState {
    const cached = this.creaseState.get(matchId);
    if (cached && cached.innings === innings) {
      return cached;
    }
    const innBalls = existingBalls.filter((b) => b.innings === innings);
    let legalBalls = 0;
    let wickets = 0;
    for (const b of innBalls) {
      if (b.isLegal) legalBalls += 1;
      if (b.isWicket) wickets += 1;
    }
    const state: InningsCreaseState = {
      innings,
      strikerIndex: wickets === 0 ? 0 : Math.min(wickets + 1, 10),
      nonStrikerIndex: wickets === 0 ? 1 : Math.min(wickets, 10),
      nextBatterIndex: Math.min(wickets + 2, 11),
      legalBalls,
      wickets,
    };
    this.creaseState.set(matchId, state);
    return state;
  }

  private runExclusive<T>(matchId: string, task: () => Promise<T>): Promise<T> {
    const previous = this.inFlight.get(matchId) ?? Promise.resolve();
    const next = previous.then(task, task);
    this.inFlight.set(
      matchId,
      next.finally(() => {
        if (this.inFlight.get(matchId) === next) {
          this.inFlight.delete(matchId);
        }
      })
    );
    return next;
  }
}
