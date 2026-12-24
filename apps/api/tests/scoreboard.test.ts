import { describe, expect, it } from "vitest";
import {
  calculateRunRate,
  computeScoreboard,
  formatOvers,
  type Ball,
} from "@krikbuzz/shared";

function makeBall(overrides: Partial<Ball>): Ball {
  return {
    id: crypto.randomUUID(),
    matchId: "demo",
    seq: 1,
    innings: 1,
    overNumber: 0,
    ballInOver: 1,
    isLegal: true,
    batsman: "Rohit Sharma",
    bowler: "Mitchell Starc",
    runsBatter: 0,
    runsExtras: 0,
    extraType: null,
    totalRuns: 0,
    isWicket: false,
    wicketKind: null,
    dismissedPlayer: null,
    commentary: null,
    createdAt: new Date().toISOString(),
    ...overrides,
  };
}

describe("scoreboard calculation", () => {
  it("formats legal balls into overs accurately", () => {
    expect(formatOvers(0)).toBe("0.0");
    expect(formatOvers(1)).toBe("0.1");
    expect(formatOvers(5)).toBe("0.5");
    expect(formatOvers(6)).toBe("1.0");
    expect(formatOvers(13)).toBe("2.1");
  });

  it("calculates run rate correctly and handles zero balls", () => {
    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(12, 6)).toBe(12);
    expect(calculateRunRate(10, 4)).toBe(15);
    expect(calculateRunRate(7, 3)).toBe(14);
  });

  it("counts legal balls only for overs and excludes wides from batter balls faced", () => {
    const balls: Ball[] = [
      makeBall({ seq: 1, runsBatter: 4, totalRuns: 4, isLegal: true }),
      makeBall({
        seq: 2,
        runsBatter: 0,
        runsExtras: 1,
        extraType: "wide",
        totalRuns: 1,
        isLegal: false,
      }),
      makeBall({
        seq: 3,
        runsBatter: 1,
        runsExtras: 1,
        extraType: "noball",
        totalRuns: 2,
        isLegal: false,
      }),
      makeBall({
        seq: 4,
        runsBatter: 0,
        runsExtras: 1,
        extraType: "legbye",
        totalRuns: 1,
        isLegal: true,
      }),
      makeBall({
        seq: 5,
        isLegal: true,
        isWicket: true,
        wicketKind: "bowled",
        dismissedPlayer: "Rohit Sharma",
      }),
    ];

    const sb = computeScoreboard(
      { id: "demo", teamA: "India", teamB: "Australia", oversLimit: 5, currentInnings: 1 },
      balls
    );
    const inn1 = sb.innings[0];

    expect(inn1.runs).toBe(8);
    expect(inn1.wickets).toBe(1);
    expect(inn1.legalBalls).toBe(3); // wide and noball are not legal
    expect(inn1.overs).toBe("0.3");
    expect(inn1.runRate).toBe(16);
    expect(inn1.extras).toEqual({
      wides: 1,
      noBalls: 1,
      byes: 0,
      legByes: 1,
      total: 3,
    });

    const rohit = inn1.batters.find((b) => b.name === "Rohit Sharma")!;
    expect(rohit.runs).toBe(5);
    expect(rohit.balls).toBe(4); // wide excluded, noball/legbye/wicket included
    expect(rohit.fours).toBe(1);
    expect(rohit.isOut).toBe(true);

    const starc = inn1.bowlers.find((b) => b.name === "Mitchell Starc")!;
    expect(starc.legalBalls).toBe(3);
    expect(starc.runsConceded).toBe(7); // leg-bye excluded from bowler runs
    expect(starc.wickets).toBe(1);
  });

  it("does not credit bowler wicket for runout", () => {
    const balls = [
      makeBall({
        seq: 1,
        isWicket: true,
        wicketKind: "runout",
        dismissedPlayer: "Rohit Sharma",
      }),
    ];
    const sb = computeScoreboard(
      { id: "demo", teamA: "India", teamB: "Australia", oversLimit: 5, currentInnings: 1 },
      balls
    );
    expect(sb.innings[0].wickets).toBe(1);
    expect(sb.innings[0].bowlers[0].wickets).toBe(0);
    expect(sb.innings[0].batters[0].isOut).toBe(true);
  });
});
