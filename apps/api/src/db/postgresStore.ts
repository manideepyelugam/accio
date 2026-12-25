import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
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
  UserRole,
  WicketKind,
} from "@krikbuzz/shared";
import {
  DuplicateEmailError,
  DuplicatePredictionError,
  type AppendBallInput,
  type CreateChatMessageInput,
  type CreatePredictionInput,
  type CreateUserInput,
  type Store,
  type UpsertMatchInput,
  type UserRecord,
} from "./store.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const { Pool } = pg;

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  name: string;
  role: UserRole;
  created_at: Date;
}

interface MatchRow {
  id: string;
  title: string;
  short_name: string;
  team_a: string;
  team_b: string;
  overs_limit: number;
  status: MatchStatus;
  current_innings: number;
  loop_count: number;
  created_at: Date;
  updated_at: Date;
}

interface BallRow {
  id: string;
  match_id: string;
  seq: number;
  innings: number;
  over_number: number;
  ball_in_over: number;
  is_legal: boolean;
  batsman: string;
  bowler: string;
  runs_batter: number;
  runs_extras: number;
  extra_type: ExtraType;
  total_runs: number;
  is_wicket: boolean;
  wicket_kind: WicketKind;
  dismissed_player: string | null;
  commentary: string | null;
  created_at: Date;
}

function mapUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    name: row.name,
    role: row.role,
    createdAt: row.created_at.toISOString(),
  };
}

function mapMatch(row: MatchRow): Match {
  return {
    id: row.id,
    title: row.title,
    shortName: row.short_name,
    teamA: row.team_a,
    teamB: row.team_b,
    oversLimit: row.overs_limit,
    status: row.status,
    currentInnings: row.current_innings,
    loopCount: row.loop_count,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}

function mapBall(row: BallRow): Ball {
  return {
    id: row.id,
    matchId: row.match_id,
    seq: row.seq,
    innings: row.innings,
    overNumber: row.over_number,
    ballInOver: row.ball_in_over,
    isLegal: row.is_legal,
    batsman: row.batsman,
    bowler: row.bowler,
    runsBatter: row.runs_batter,
    runsExtras: row.runs_extras,
    extraType: row.extra_type,
    totalRuns: row.total_runs,
    isWicket: row.is_wicket,
    wicketKind: row.wicket_kind,
    dismissedPlayer: row.dismissed_player,
    commentary: row.commentary,
    createdAt: row.created_at.toISOString(),
  };
}

export class PostgresStore implements Store {
  private pool: pg.Pool;

  constructor(databaseUrl: string) {
    this.pool = new Pool({ connectionString: databaseUrl });
  }

  async init(): Promise<void> {
    const sqlPath = path.resolve(__dirname, "migrations/001_init.sql");
    const sql = await fs.readFile(sqlPath, "utf8");
    await this.pool.query(sql);
  }

  async close(): Promise<void> {
    await this.pool.end();
  }

  async createUser(input: CreateUserInput): Promise<UserRecord> {
    const normalizedEmail = input.email.trim().toLowerCase();
    try {
      const res = await this.pool.query<UserRow>(
        `INSERT INTO users (id, email, password_hash, name, role)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, email, password_hash, name, role, created_at`,
        [input.id, normalizedEmail, input.passwordHash, input.name.trim(), input.role]
      );
      return mapUser(res.rows[0]);
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new DuplicateEmailError(normalizedEmail);
      }
      throw err;
    }
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const res = await this.pool.query<UserRow>(
      `SELECT id, email, password_hash, name, role, created_at
       FROM users WHERE email = $1`,
      [email.trim().toLowerCase()]
    );
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async findUserById(id: string): Promise<UserRecord | null> {
    const res = await this.pool.query<UserRow>(
      `SELECT id, email, password_hash, name, role, created_at
       FROM users WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapUser(res.rows[0]) : null;
  }

  async upsertMatch(input: UpsertMatchInput): Promise<Match> {
    const res = await this.pool.query<MatchRow>(
      `INSERT INTO matches (id, title, short_name, team_a, team_b, overs_limit, status, current_innings)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET
         title = EXCLUDED.title,
         short_name = EXCLUDED.short_name,
         team_a = EXCLUDED.team_a,
         team_b = EXCLUDED.team_b,
         overs_limit = EXCLUDED.overs_limit,
         status = EXCLUDED.status,
         updated_at = NOW()
       RETURNING *`,
      [
        input.id,
        input.title,
        input.shortName,
        input.teamA,
        input.teamB,
        input.oversLimit,
        input.status,
        input.currentInnings ?? 1,
      ]
    );
    return mapMatch(res.rows[0]);
  }

  async listMatches(): Promise<Match[]> {
    const res = await this.pool.query<MatchRow>(
      `SELECT * FROM matches ORDER BY created_at ASC`
    );
    return res.rows.map(mapMatch);
  }

  async getMatch(id: string): Promise<Match | null> {
    const res = await this.pool.query<MatchRow>(
      `SELECT * FROM matches WHERE id = $1`,
      [id]
    );
    return res.rows[0] ? mapMatch(res.rows[0]) : null;
  }

  async updateMatchState(
    id: string,
    patch: Partial<Pick<Match, "status" | "currentInnings" | "loopCount">>
  ): Promise<Match | null> {
    const sets: string[] = ["updated_at = NOW()"];
    const values: unknown[] = [];

    if (patch.status !== undefined) {
      values.push(patch.status);
      sets.push(`status = $${values.length}`);
    }
    if (patch.currentInnings !== undefined) {
      values.push(patch.currentInnings);
      sets.push(`current_innings = $${values.length}`);
    }
    if (patch.loopCount !== undefined) {
      values.push(patch.loopCount);
      sets.push(`loop_count = $${values.length}`);
    }

    values.push(id);
    const res = await this.pool.query<MatchRow>(
      `UPDATE matches SET ${sets.join(", ")} WHERE id = $${values.length} RETURNING *`,
      values
    );
    return res.rows[0] ? mapMatch(res.rows[0]) : null;
  }

  async appendBall(input: AppendBallInput): Promise<Ball> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      const seqRes = await client.query<{ next_seq: number }>(
        `UPDATE matches
         SET next_seq = next_seq + 1, updated_at = NOW()
         WHERE id = $1
         RETURNING next_seq - 1 AS next_seq`,
        [input.matchId]
      );
      if (seqRes.rowCount === 0) {
        throw new Error(`Match not found: ${input.matchId}`);
      }
      const seq = seqRes.rows[0].next_seq;

      const ballRes = await client.query<BallRow>(
        `INSERT INTO balls (
           id, match_id, seq, innings, over_number, ball_in_over, is_legal,
           batsman, bowler, runs_batter, runs_extras, extra_type, total_runs,
           is_wicket, wicket_kind, dismissed_player, commentary
         )
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)
         RETURNING *`,
        [
          input.id,
          input.matchId,
          seq,
          input.innings,
          input.overNumber,
          input.ballInOver,
          input.isLegal,
          input.batsman,
          input.bowler,
          input.runsBatter,
          input.runsExtras,
          input.extraType,
          input.totalRuns,
          input.isWicket,
          input.wicketKind,
          input.dismissedPlayer,
          input.commentary,
        ]
      );
      await client.query("COMMIT");
      return mapBall(ballRes.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async getBallsSince(matchId: string, sinceSeq: number): Promise<Ball[]> {
    const res = await this.pool.query<BallRow>(
      `SELECT * FROM balls
       WHERE match_id = $1 AND seq > $2
       ORDER BY seq ASC`,
      [matchId, sinceSeq]
    );
    return res.rows.map(mapBall);
  }

  async getAllBalls(matchId: string): Promise<Ball[]> {
    return this.getBallsSince(matchId, 0);
  }

  async resetMatchBalls(matchId: string, incrementLoop: boolean): Promise<Match> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`DELETE FROM balls WHERE match_id = $1`, [matchId]);
      await client.query(`DELETE FROM innings_summaries WHERE match_id = $1`, [matchId]);
      const res = await client.query<MatchRow>(
        `UPDATE matches
         SET next_seq = 1,
             current_innings = 1,
             status = 'live',
             loop_count = loop_count + $2,
             updated_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [matchId, incrementLoop ? 1 : 0]
      );
      if (res.rowCount === 0) {
        throw new Error(`Match not found: ${matchId}`);
      }
      await client.query("COMMIT");
      return mapMatch(res.rows[0]);
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      client.release();
    }
  }

  async updateBallCommentary(
    matchId: string,
    seq: number,
    commentary: string
  ): Promise<Ball | null> {
    const res = await this.pool.query<BallRow>(
      `UPDATE balls SET commentary = $3 WHERE match_id = $1 AND seq = $2 RETURNING *`,
      [matchId, seq, commentary]
    );
    return res.rows[0] ? mapBall(res.rows[0]) : null;
  }

  async createPrediction(input: CreatePredictionInput): Promise<Prediction> {
    try {
      const res = await this.pool.query<{
        id: string;
        match_id: string;
        user_id: string;
        innings: number;
        over_number: number;
        bucket: PredictionBucket;
        points_awarded: number | null;
        created_at: Date;
      }>(
        `INSERT INTO predictions (id, match_id, user_id, innings, over_number, bucket)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING *`,
        [input.id, input.matchId, input.userId, input.innings, input.overNumber, input.bucket]
      );
      const r = res.rows[0];
      return {
        id: r.id,
        matchId: r.match_id,
        userId: r.user_id,
        innings: r.innings,
        overNumber: r.over_number,
        bucket: r.bucket,
        pointsAwarded: r.points_awarded,
        createdAt: r.created_at.toISOString(),
      };
    } catch (err) {
      if ((err as { code?: string }).code === "23505") {
        throw new DuplicatePredictionError();
      }
      throw err;
    }
  }

  async getUnscoredPredictionsForOver(
    matchId: string,
    innings: number,
    overNumber: number
  ): Promise<Prediction[]> {
    const res = await this.pool.query<{
      id: string;
      match_id: string;
      user_id: string;
      innings: number;
      over_number: number;
      bucket: PredictionBucket;
      points_awarded: number | null;
      created_at: Date;
    }>(
      `SELECT * FROM predictions
       WHERE match_id = $1 AND innings = $2 AND over_number = $3 AND points_awarded IS NULL`,
      [matchId, innings, overNumber]
    );
    return res.rows.map((r) => ({
      id: r.id,
      matchId: r.match_id,
      userId: r.user_id,
      innings: r.innings,
      overNumber: r.over_number,
      bucket: r.bucket,
      pointsAwarded: r.points_awarded,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async getPredictionsByUser(
    matchId: string,
    userId: string
  ): Promise<Prediction[]> {
    const res = await this.pool.query<{
      id: string;
      match_id: string;
      user_id: string;
      innings: number;
      over_number: number;
      bucket: PredictionBucket;
      points_awarded: number | null;
      created_at: Date;
    }>(
      `SELECT * FROM predictions WHERE match_id = $1 AND user_id = $2 ORDER BY innings ASC, over_number ASC`,
      [matchId, userId]
    );
    return res.rows.map((r) => ({
      id: r.id,
      matchId: r.match_id,
      userId: r.user_id,
      innings: r.innings,
      overNumber: r.over_number,
      bucket: r.bucket,
      pointsAwarded: r.points_awarded,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async setPredictionPoints(predictionId: string, points: number): Promise<void> {
    await this.pool.query(
      `UPDATE predictions SET points_awarded = $2 WHERE id = $1`,
      [predictionId, points]
    );
  }

  async getLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
    const res = await this.pool.query<{
      user_id: string;
      user_name: string;
      points: string;
      correct_predictions: string;
      adjacent_predictions: string;
      total_predictions: string;
    }>(
      `SELECT
         p.user_id,
         u.name AS user_name,
         COALESCE(SUM(p.points_awarded), 0) AS points,
         COUNT(*) FILTER (WHERE p.points_awarded = 10) AS correct_predictions,
         COUNT(*) FILTER (WHERE p.points_awarded = 3) AS adjacent_predictions,
         COUNT(*) AS total_predictions
       FROM predictions p
       JOIN users u ON u.id = p.user_id
       WHERE p.match_id = $1
       GROUP BY p.user_id, u.name
       ORDER BY points DESC, correct_predictions DESC, user_name ASC`,
      [matchId]
    );
    return res.rows.map((r, idx) => ({
      rank: idx + 1,
      userId: r.user_id,
      userName: r.user_name,
      points: Number(r.points),
      correctPredictions: Number(r.correct_predictions),
      adjacentPredictions: Number(r.adjacent_predictions),
      totalPredictions: Number(r.total_predictions),
    }));
  }

  async createChatMessage(input: CreateChatMessageInput): Promise<ChatMessage> {
    const res = await this.pool.query<{
      id: string;
      match_id: string;
      user_id: string;
      user_name: string;
      text: string;
      created_at: Date;
    }>(
      `INSERT INTO chat_messages (id, match_id, user_id, user_name, text)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [input.id, input.matchId, input.userId, input.userName, input.text]
    );
    const r = res.rows[0];
    return {
      id: r.id,
      matchId: r.match_id,
      userId: r.user_id,
      userName: r.user_name,
      text: r.text,
      createdAt: r.created_at.toISOString(),
    };
  }

  async listChatMessages(matchId: string, limit = 50): Promise<ChatMessage[]> {
    const safeLimit = Math.max(1, Math.min(200, limit));
    const res = await this.pool.query<{
      id: string;
      match_id: string;
      user_id: string;
      user_name: string;
      text: string;
      created_at: Date;
    }>(
      `SELECT * FROM (
         SELECT * FROM chat_messages
         WHERE match_id = $1
         ORDER BY created_at DESC
         LIMIT $2
       ) sub
       ORDER BY created_at ASC`,
      [matchId, safeLimit]
    );
    return res.rows.map((r) => ({
      id: r.id,
      matchId: r.match_id,
      userId: r.user_id,
      userName: r.user_name,
      text: r.text,
      createdAt: r.created_at.toISOString(),
    }));
  }

  async saveInningsSummary(summary: InningsSummary): Promise<InningsSummary> {
    const res = await this.pool.query<{
      match_id: string;
      innings: number;
      highlights: string[];
      generated_at: Date;
    }>(
      `INSERT INTO innings_summaries (match_id, innings, highlights, generated_at)
       VALUES ($1, $2, $3::jsonb, $4)
       ON CONFLICT (match_id, innings) DO UPDATE SET
         highlights = EXCLUDED.highlights,
         generated_at = EXCLUDED.generated_at
       RETURNING *`,
      [summary.matchId, summary.innings, JSON.stringify(summary.highlights), summary.generatedAt]
    );
    const r = res.rows[0];
    return {
      matchId: r.match_id,
      innings: r.innings,
      highlights: r.highlights,
      generatedAt: r.generated_at.toISOString(),
    };
  }

  async getInningsSummaries(matchId: string): Promise<InningsSummary[]> {
    const res = await this.pool.query<{
      match_id: string;
      innings: number;
      highlights: string[];
      generated_at: Date;
    }>(
      `SELECT * FROM innings_summaries WHERE match_id = $1 ORDER BY innings ASC`,
      [matchId]
    );
    return res.rows.map((r) => ({
      matchId: r.match_id,
      innings: r.innings,
      highlights: r.highlights,
      generatedAt: r.generated_at.toISOString(),
    }));
  }
}
