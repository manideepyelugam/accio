import type { Ball, ExtraType, Match, MatchStatus, PublicUser, UserRole, WicketKind } from "@krikbuzz/shared";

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

export class DuplicateEmailError extends Error {
  constructor(email: string) {
    super(`Email already registered: ${email}`);
    this.name = "DuplicateEmailError";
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
  getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]>;
  getAllBalls(matchId: string): Promise<Ball[]>;
  resetMatchBalls(matchId: string, incrementLoop: boolean): Promise<Match>;
}
