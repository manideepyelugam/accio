import type {
  AuthResponse,
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchWithScore,
  Prediction,
  PredictionBucket,
  PublicUser,
} from "@krikbuzz/shared";

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly retryAfterSec?: number
  ) {
    super(message);
    this.name = "ApiError";
  }
}

const API_BASE = "";

async function requestJson<T>(
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers = new Headers(options.headers);
  if (options.body && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  if (token) {
    headers.set("Authorization", `Bearer ${token}`);
  }

  const res = await fetch(`${API_BASE}${path}`, {
    ...options,
    headers,
  });

  const data = (await res.json().catch(() => ({}))) as {
    error?: string;
    retryAfterSec?: number;
  };

  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error ?? `Request failed (${res.status})`,
      data.retryAfterSec
    );
  }
  return data as T;
}

export const api = {
  signup(email: string, password: string, name: string) {
    return requestJson<AuthResponse>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify({ email, password, name }),
    });
  },

  login(email: string, password: string) {
    return requestJson<AuthResponse>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify({ email, password }),
    });
  },

  me(token: string) {
    return requestJson<{ user: PublicUser }>("/api/auth/me", {}, token);
  },

  getMatches() {
    return requestJson<{ matches: MatchWithScore[] }>("/api/matches");
  },

  getBalls(matchId: string, since = 0) {
    return requestJson<{ balls: Ball[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?since=${since}`
    );
  },

  getLeaderboard(matchId: string) {
    return requestJson<{ leaderboard: LeaderboardEntry[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/leaderboard`
    );
  },

  getMyPredictions(matchId: string, token: string) {
    return requestJson<{ predictions: Prediction[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions/me`,
      {},
      token
    );
  },

  submitPrediction(
    matchId: string,
    payload: { innings: number; over: number; bucket: PredictionBucket },
    token: string
  ) {
    return requestJson<{ prediction: Prediction }>(
      `/api/matches/${encodeURIComponent(matchId)}/predictions`,
      {
        method: "POST",
        body: JSON.stringify(payload),
      },
      token
    );
  },

  getChat(matchId: string) {
    return requestJson<{ messages: ChatMessage[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat?limit=50`
    );
  },

  postChat(matchId: string, text: string, token: string) {
    return requestJson<{ message: ChatMessage }>(
      `/api/matches/${encodeURIComponent(matchId)}/chat`,
      {
        method: "POST",
        body: JSON.stringify({ text }),
      },
      token
    );
  },

  askMatch(matchId: string, question: string) {
    return requestJson<{ answer: string }>(
      `/api/matches/${encodeURIComponent(matchId)}/ask`,
      {
        method: "POST",
        body: JSON.stringify({ question }),
      }
    );
  },

  getSummaries(matchId: string) {
    return requestJson<{ summaries: InningsSummary[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/summary`
    );
  },
};
