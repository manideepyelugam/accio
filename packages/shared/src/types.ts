export type UserRole = "fan" | "admin";

export interface PublicUser {
  id: string;
  email: string;
  name: string;
  role: UserRole;
  createdAt: string;
}

export interface AuthResponse {
  token: string;
  user: PublicUser;
}

export type MatchStatus = "upcoming" | "live" | "completed";

export type ExtraType = "wide" | "noball" | "bye" | "legbye" | null;

export type WicketKind =
  | "bowled"
  | "caught"
  | "lbw"
  | "runout"
  | "stumped"
  | null;

export interface Match {
  id: string;
  title: string;
  shortName: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  status: MatchStatus;
  currentInnings: number;
  loopCount: number;
  createdAt: string;
  updatedAt: string;
}

export interface Ball {
  id: string;
  matchId: string;
  seq: number;
  innings: number;
  overNumber: number;
  ballInOver: number;
  isLegal: boolean;
  batsman: string;
  bowler: string;
  runsBatter: number;
  runsExtras: number;
  extraType: ExtraType;
  totalRuns: number;
  isWicket: boolean;
  wicketKind: WicketKind;
  dismissedPlayer: string | null;
  commentary: string | null;
  createdAt: string;
}

export interface BatterStats {
  name: string;
  runs: number;
  balls: number;
  fours: number;
  sixes: number;
  strikeRate: number;
  isOut: boolean;
}

export interface BowlerStats {
  name: string;
  legalBalls: number;
  overs: string;
  runsConceded: number;
  wickets: number;
  economy: number;
}

export interface InningsScore {
  innings: number;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  overs: string;
  runRate: number;
  lastSeq: number;
  extras: {
    wides: number;
    noBalls: number;
    byes: number;
    legByes: number;
    total: number;
  };
  batters: BatterStats[];
  bowlers: BowlerStats[];
}

export interface Scoreboard {
  matchId: string;
  currentInnings: number;
  innings: InningsScore[];
  target: number | null;
  resultText: string | null;
  lastSeq: number;
}

export interface MatchWithScore extends Match {
  scoreboard: Scoreboard;
}

export interface BallWsMessage {
  type: "ball";
  seq: number;
  matchId: string;
  ball: Ball;
  scoreboard: Scoreboard;
}

export interface MatchResetWsMessage {
  type: "reset";
  matchId: string;
  match: Match;
  scoreboard: Scoreboard;
}

export interface PongWsMessage {
  type: "pong";
  ts: number;
}

export type PredictionBucket = "0-5" | "6-10" | "11+";

export interface Prediction {
  id: string;
  matchId: string;
  userId: string;
  innings: number;
  overNumber: number;
  bucket: PredictionBucket;
  pointsAwarded: number | null;
  createdAt: string;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  userName: string;
  points: number;
  correctPredictions: number;
  adjacentPredictions: number;
  totalPredictions: number;
}

export interface ChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: string;
}

export interface InningsSummary {
  matchId: string;
  innings: number;
  highlights: string[];
  generatedAt: string;
}

export interface CommentaryWsMessage {
  type: "commentary";
  seq: number;
  matchId: string;
  commentary: string;
}

export interface ChatWsMessage {
  type: "chat";
  matchId: string;
  message: ChatMessage;
}

export interface LeaderboardWsMessage {
  type: "leaderboard";
  matchId: string;
  innings: number;
  over: number;
  leaderboard: LeaderboardEntry[];
}

export interface InningsSummaryWsMessage {
  type: "innings_summary";
  matchId: string;
  summary: InningsSummary;
}

export type WsServerMessage =
  | BallWsMessage
  | MatchResetWsMessage
  | CommentaryWsMessage
  | ChatWsMessage
  | LeaderboardWsMessage
  | InningsSummaryWsMessage
  | PongWsMessage;
