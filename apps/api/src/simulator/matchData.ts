import type { ExtraType, WicketKind } from "@krikbuzz/shared";

export interface TeamRoster {
  name: string;
  batters: string[];
  bowlers: string[];
}

export const TEAM_ROSTERS: Record<string, TeamRoster> = {
  India: {
    name: "India",
    batters: [
      "Rohit Sharma",
      "Yashasvi Jaiswal",
      "Virat Kohli",
      "Suryakumar Yadav",
      "Rishabh Pant",
      "Hardik Pandya",
      "Ravindra Jadeja",
      "Axar Patel",
      "Kuldeep Yadav",
      "Jasprit Bumrah",
      "Arshdeep Singh",
    ],
    bowlers: [
      "Jasprit Bumrah",
      "Arshdeep Singh",
      "Hardik Pandya",
      "Kuldeep Yadav",
      "Axar Patel",
    ],
  },
  Australia: {
    name: "Australia",
    batters: [
      "Travis Head",
      "Mitchell Marsh",
      "David Warner",
      "Glenn Maxwell",
      "Marcus Stoinis",
      "Tim David",
      "Matthew Wade",
      "Pat Cummins",
      "Mitchell Starc",
      "Adam Zampa",
      "Josh Hazlewood",
    ],
    bowlers: [
      "Mitchell Starc",
      "Josh Hazlewood",
      "Pat Cummins",
      "Adam Zampa",
      "Glenn Maxwell",
    ],
  },
};

export function getRosterForTeam(teamName: string): TeamRoster {
  if (TEAM_ROSTERS[teamName]) return TEAM_ROSTERS[teamName];
  return {
    name: teamName,
    batters: Array.from({ length: 11 }, (_, i) => `${teamName} Batter ${i + 1}`),
    bowlers: Array.from({ length: 5 }, (_, i) => `${teamName} Bowler ${i + 1}`),
  };
}

export interface BallOutcome {
  isLegal: boolean;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  totalRuns: number;
  isWicket: boolean;
  wicketKind: WicketKind;
}

const WICKET_KINDS: Exclude<WicketKind, null>[] = [
  "bowled",
  "caught",
  "lbw",
  "runout",
  "stumped",
];

/**
 * Generates a realistic T20 delivery outcome using a random roll in [0, 1).
 */
export function pickBallOutcome(rng: () => number = Math.random): BallOutcome {
  const r = rng();

  if (r < 0.28) {
    return { isLegal: true, runsBatter: 0, runsExtras: 0, extraType: null, totalRuns: 0, isWicket: false, wicketKind: null };
  }
  if (r < 0.6) {
    return { isLegal: true, runsBatter: 1, runsExtras: 0, extraType: null, totalRuns: 1, isWicket: false, wicketKind: null };
  }
  if (r < 0.72) {
    return { isLegal: true, runsBatter: 2, runsExtras: 0, extraType: null, totalRuns: 2, isWicket: false, wicketKind: null };
  }
  if (r < 0.74) {
    return { isLegal: true, runsBatter: 3, runsExtras: 0, extraType: null, totalRuns: 3, isWicket: false, wicketKind: null };
  }
  if (r < 0.85) {
    return { isLegal: true, runsBatter: 4, runsExtras: 0, extraType: null, totalRuns: 4, isWicket: false, wicketKind: null };
  }
  if (r < 0.9) {
    return { isLegal: true, runsBatter: 6, runsExtras: 0, extraType: null, totalRuns: 6, isWicket: false, wicketKind: null };
  }
  if (r < 0.93) {
    return { isLegal: false, runsBatter: 0, runsExtras: 1, extraType: "wide", totalRuns: 1, isWicket: false, wicketKind: null };
  }
  if (r < 0.95) {
    const bat = rng() < 0.4 ? 1 : 0;
    return { isLegal: false, runsBatter: bat, runsExtras: 1, extraType: "noball", totalRuns: 1 + bat, isWicket: false, wicketKind: null };
  }
  if (r < 0.96) {
    return { isLegal: true, runsBatter: 0, runsExtras: 1, extraType: "legbye", totalRuns: 1, isWicket: false, wicketKind: null };
  }

  const kind = WICKET_KINDS[Math.floor(rng() * WICKET_KINDS.length)];
  return { isLegal: true, runsBatter: 0, runsExtras: 0, extraType: null, totalRuns: 0, isWicket: true, wicketKind: kind };
}
