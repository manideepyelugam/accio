import type {
  Ball,
  ChatMessage,
  ExtraType,
  InningsSummary,
  LeaderboardEntry,
  Match,
  MatchStatus,
  Prediction,
  PredictionBucket,
  PublicUser,
  UserRole,
  WicketKind,
} from "@krikbuzz/shared";

export interface UserRecord extends PublicUser {
  passwordHash: string;
}

export interface CreateUserInput {
  id: string;
  email: string;
  passwordHash: string;
  name: string;
  role: UserRole;
}

export interface UpsertMatchInput {
  id: string;
  title: string;
  shortName: string;
  teamA: string;
  teamB: string;
  oversLimit: number;
  status: MatchStatus;
  currentInnings?: number;
}

export interface AppendBallInput {
  id: string;
  matchId: string;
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
}

export interface CreatePredictionInput {
  id: string;
  matchId: string;
  userId: string;
  innings: number;
  overNumber: number;
  bucket: PredictionBucket;
}

export interface CreateChatMessageInput {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
}

export class DuplicateEmailError extends Error {
  constructor(email: string) {
    super(`Email already registered: ${email}`);
    this.name = "DuplicateEmailError";
  }
}

export class DuplicatePredictionError extends Error {
  constructor() {
    super("You have already submitted a prediction for this over");
    this.name = "DuplicatePredictionError";
  }
}

export interface Store {
  init(): Promise<void>;
  close(): Promise<void>;

  // Users
  createUser(input: CreateUserInput): Promise<UserRecord>;
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(id: string): Promise<UserRecord | null>;

  // Matches
  upsertMatch(input: UpsertMatchInput): Promise<Match>;
  listMatches(): Promise<Match[]>;
  getMatch(id: string): Promise<Match | null>;
  updateMatchState(
    id: string,
    patch: Partial<Pick<Match, "status" | "currentInnings" | "loopCount">>
  ): Promise<Match | null>;

  // Balls (strictly increasing seq per match, assigned atomically by store)
  appendBall(input: AppendBallInput): Promise<Ball>;
  updateBallCommentary(matchId: string, seq: number, commentary: string): Promise<Ball | null>;
  getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]>;
  getAllBalls(matchId: string): Promise<Ball[]>;
  resetMatchBalls(matchId: string, incrementLoop: boolean): Promise<Match>;

  // Predictions & leaderboard (M4)
  createPrediction(input: CreatePredictionInput): Promise<Prediction>;
  getUnscoredPredictionsForOver(
    matchId: string,
    innings: number,
    overNumber: number
  ): Promise<Prediction[]>;
  getPredictionsByUser(matchId: string, userId: string): Promise<Prediction[]>;
  setPredictionPoints(predictionId: string, points: number): Promise<void>;
  getLeaderboard(matchId: string): Promise<LeaderboardEntry[]>;

  // Chat (M5)
  createChatMessage(input: CreateChatMessageInput): Promise<ChatMessage>;
  listChatMessages(matchId: string, limit?: number): Promise<ChatMessage[]>;

  // Innings summaries (G2)
  saveInningsSummary(summary: InningsSummary): Promise<InningsSummary>;
  getInningsSummaries(matchId: string): Promise<InningsSummary[]>;
}
