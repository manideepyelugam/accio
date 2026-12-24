import type {
  Ball,
  BatterStats,
  BowlerStats,
  InningsScore,
  Match,
  Scoreboard,
} from "./types.js";

export function formatOvers(legalBalls: number): string {
  const safeBalls = Math.max(0, Math.floor(legalBalls));
  const completedOvers = Math.floor(safeBalls / 6);
  const rem = safeBalls % 6;
  return `${completedOvers}.${rem}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) return 0;
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

export function computeInningsScore(
  balls: Ball[],
  inningsNumber: number,
  battingTeam: string,
  bowlingTeam: string
): InningsScore {
  const inningsBalls = balls
    .filter((b) => b.innings === inningsNumber)
    .sort((a, b) => a.seq - b.seq);

  let runs = 0;
  let wickets = 0;
  let legalBalls = 0;
  let lastSeq = 0;
  const extras = { wides: 0, noBalls: 0, byes: 0, legByes: 0, total: 0 };

  const battersMap = new Map<string, Omit<BatterStats, "strikeRate">>();
  const bowlersMap = new Map<string, Omit<BowlerStats, "overs" | "economy">>();

  const getBatter = (name: string) => {
    let entry = battersMap.get(name);
    if (!entry) {
      entry = { name, runs: 0, balls: 0, fours: 0, sixes: 0, isOut: false };
      battersMap.set(name, entry);
    }
    return entry;
  };

  const getBowler = (name: string) => {
    let entry = bowlersMap.get(name);
    if (!entry) {
      entry = { name, legalBalls: 0, runsConceded: 0, wickets: 0 };
      bowlersMap.set(name, entry);
    }
    return entry;
  };

  for (const ball of inningsBalls) {
    runs += ball.totalRuns;
    if (ball.seq > lastSeq) lastSeq = ball.seq;

    if (ball.isLegal) {
      legalBalls += 1;
    }

    if (ball.extraType === "wide") {
      extras.wides += ball.runsExtras;
      extras.total += ball.runsExtras;
    } else if (ball.extraType === "noball") {
      extras.noBalls += ball.runsExtras;
      extras.total += ball.runsExtras;
    } else if (ball.extraType === "bye") {
      extras.byes += ball.runsExtras;
      extras.total += ball.runsExtras;
    } else if (ball.extraType === "legbye") {
      extras.legByes += ball.runsExtras;
      extras.total += ball.runsExtras;
    }

    const batter = getBatter(ball.batsman);
    batter.runs += ball.runsBatter;
    // Wides do not count as a ball faced by the batter; no-balls do.
    if (ball.extraType !== "wide") {
      batter.balls += 1;
    }
    if (ball.runsBatter === 4) batter.fours += 1;
    if (ball.runsBatter === 6) batter.sixes += 1;

    const bowler = getBowler(ball.bowler);
    if (ball.isLegal) {
      bowler.legalBalls += 1;
    }
    // Byes and leg-byes are not charged against the bowler.
    if (ball.extraType !== "bye" && ball.extraType !== "legbye") {
      bowler.runsConceded += ball.totalRuns;
    }

    if (ball.isWicket) {
      wickets += 1;
      const outName = ball.dismissedPlayer ?? ball.batsman;
      getBatter(outName).isOut = true;
      if (ball.wicketKind !== "runout") {
        bowler.wickets += 1;
      }
    }
  }

  const batters: BatterStats[] = Array.from(battersMap.values()).map((b) => ({
    ...b,
    strikeRate: b.balls > 0 ? Number(((b.runs * 100) / b.balls).toFixed(1)) : 0,
  }));

  const bowlers: BowlerStats[] = Array.from(bowlersMap.values()).map((bw) => ({
    ...bw,
    overs: formatOvers(bw.legalBalls),
    economy: calculateRunRate(bw.runsConceded, bw.legalBalls),
  }));

  return {
    innings: inningsNumber,
    battingTeam,
    bowlingTeam,
    runs,
    wickets,
    legalBalls,
    overs: formatOvers(legalBalls),
    runRate: calculateRunRate(runs, legalBalls),
    lastSeq,
    extras,
    batters,
    bowlers,
  };
}

export function computeScoreboard(
  match: Pick<Match, "id" | "teamA" | "teamB" | "oversLimit" | "currentInnings">,
  balls: Ball[]
): Scoreboard {
  const ordered = [...balls].sort((a, b) => a.seq - b.seq);
  const inningsNumbers = Array.from(
    new Set(ordered.map((b) => b.innings).concat([1]))
  ).sort((a, b) => a - b);

  const innings: InningsScore[] = inningsNumbers.map((num) => {
    const battingTeam = num === 1 ? match.teamA : match.teamB;
    const bowlingTeam = num === 1 ? match.teamB : match.teamA;
    return computeInningsScore(ordered, num, battingTeam, bowlingTeam);
  });

  const first = innings.find((i) => i.innings === 1);
  const second = innings.find((i) => i.innings === 2);
  const target = second && first ? first.runs + 1 : null;

  let resultText: string | null = null;
  if (first && second && target !== null) {
    const maxLegalBalls = match.oversLimit * 6;
    if (second.runs >= target) {
      const wicketsLeft = Math.max(0, 10 - second.wickets);
      resultText = `${second.battingTeam} won by ${wicketsLeft} wicket${wicketsLeft === 1 ? "" : "s"}`;
    } else if (second.wickets >= 10 || second.legalBalls >= maxLegalBalls) {
      if (second.runs === first.runs) {
        resultText = "Match tied";
      } else {
        const margin = first.runs - second.runs;
        resultText = `${first.battingTeam} won by ${margin} run${margin === 1 ? "" : "s"}`;
      }
    }
  }

  const lastSeq = ordered.length > 0 ? ordered[ordered.length - 1].seq : 0;

  return {
    matchId: match.id,
    currentInnings: match.currentInnings,
    innings,
    target,
    resultText,
    lastSeq,
  };
}
