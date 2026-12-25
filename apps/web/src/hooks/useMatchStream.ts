import { useEffect, useRef, useState } from "react";
import type {
  Ball,
  ChatMessage,
  InningsSummary,
  LeaderboardEntry,
  MatchWithScore,
  WsServerMessage,
} from "@krikbuzz/shared";
import { api } from "../api";

export type ConnectionState = "connecting" | "live" | "reconnecting" | "offline";

const SNAPSHOT_KEY_PREFIX = "krikbuzz:snapshot:";

interface CachedSnapshot {
  match: MatchWithScore;
  balls: Ball[];
  summaries: InningsSummary[];
  savedAt: string;
}

function readSnapshot(matchId: string): CachedSnapshot | null {
  try {
    const raw = localStorage.getItem(`${SNAPSHOT_KEY_PREFIX}${matchId}`);
    if (!raw) return null;
    return JSON.parse(raw) as CachedSnapshot;
  } catch {
    return null;
  }
}

function writeSnapshot(matchId: string, snapshot: CachedSnapshot): void {
  try {
    localStorage.setItem(
      `${SNAPSHOT_KEY_PREFIX}${matchId}`,
      JSON.stringify(snapshot)
    );
  } catch {
    // Ignore storage quota errors
  }
}

export function useMatchStream(matchId: string, wicketAlertsEnabled: boolean) {
  const [match, setMatch] = useState<MatchWithScore | null>(null);
  const [balls, setBalls] = useState<Ball[]>([]);
  const [leaderboard, setLeaderboard] = useState<LeaderboardEntry[]>([]);
  const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
  const [summaries, setSummaries] = useState<InningsSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [usingCachedSnapshot, setUsingCachedSnapshot] = useState(false);
  const [connectionState, setConnectionState] =
    useState<ConnectionState>("connecting");

  const lastSeqRef = useRef(0);
  const wicketAlertsRef = useRef(wicketAlertsEnabled);
  wicketAlertsRef.current = wicketAlertsEnabled;

  // Keep offline cache fresh whenever match/balls/summaries update.
  useEffect(() => {
    if (!match) return;
    writeSnapshot(matchId, {
      match,
      balls: balls.slice(-60),
      summaries,
      savedAt: new Date().toISOString(),
    });
  }, [matchId, match, balls, summaries]);

  useEffect(() => {
    let cancelled = false;
    let ws: WebSocket | null = null;
    let reconnectTimer: number | null = null;
    let attempt = 0;

    async function loadInitial() {
      setLoading(true);
      setError(null);
      setUsingCachedSnapshot(false);

      try {
        const [matchesRes, ballsRes, boardRes, chatRes, sumRes] =
          await Promise.all([
            api.getMatches(),
            api.getBalls(matchId, 0),
            api.getLeaderboard(matchId),
            api.getChat(matchId),
            api.getSummaries(matchId),
          ]);

        if (cancelled) return;
        const found =
          matchesRes.matches.find((m) => m.id === matchId) ??
          matchesRes.matches[0] ??
          null;
        setMatch(found);
        setBalls(ballsRes.balls);
        lastSeqRef.current =
          ballsRes.balls.length > 0
            ? ballsRes.balls[ballsRes.balls.length - 1].seq
            : 0;
        setLeaderboard(boardRes.leaderboard);
        setChatMessages(chatRes.messages);
        setSummaries(sumRes.summaries);
      } catch (err) {
        if (cancelled) return;
        const cached = readSnapshot(matchId);
        if (cached) {
          setMatch(cached.match);
          setBalls(cached.balls);
          setSummaries(cached.summaries);
          lastSeqRef.current = cached.match.scoreboard.lastSeq;
          setUsingCachedSnapshot(true);
          setConnectionState("offline");
        } else {
          setError(
            err instanceof Error ? err.message : "Failed to load match data"
          );
        }
      } finally {
        if (!cancelled) {
          setLoading(false);
          connectWs();
        }
      }
    }

    function connectWs() {
      if (cancelled) return;
      if (!navigator.onLine) {
        setConnectionState("offline");
        return;
      }

      const protocol = window.location.protocol === "https:" ? "wss" : "ws";
      const wsUrl = `${protocol}://${window.location.host}/ws?matchId=${encodeURIComponent(
        matchId
      )}&since=${lastSeqRef.current}`;

      setConnectionState(attempt === 0 ? "connecting" : "reconnecting");
      ws = new WebSocket(wsUrl);

      ws.onopen = () => {
        if (cancelled) return;
        attempt = 0;
        setConnectionState("live");
        setUsingCachedSnapshot(false);
      };

      ws.onmessage = (event) => {
        if (cancelled) return;
        let msg: WsServerMessage;
        try {
          msg = JSON.parse(String(event.data)) as WsServerMessage;
        } catch {
          return;
        }

        if (msg.type === "ball") {
          setMatch((prev) =>
            prev
              ? {
                  ...prev,
                  currentInnings: msg.scoreboard.currentInnings,
                  scoreboard: msg.scoreboard,
                }
              : prev
          );
          setBalls((prev) => {
            if (prev.some((b) => b.seq === msg.seq)) return prev;
            const next = [...prev, msg.ball].sort((a, b) => a.seq - b.seq);
            return next;
          });
          if (msg.seq > lastSeqRef.current) {
            lastSeqRef.current = msg.seq;
          }

          if (
            msg.ball.isWicket &&
            wicketAlertsRef.current &&
            typeof Notification !== "undefined" &&
            Notification.permission === "granted"
          ) {
            new Notification("WICKET! · Krikbuzz Live", {
              body: `${msg.ball.dismissedPlayer ?? msg.ball.batsman} (${msg.ball.wicketKind ?? "out"}) — ${msg.ball.bowler}`,
            });
          }
          return;
        }

        if (msg.type === "commentary") {
          setBalls((prev) =>
            prev.map((b) =>
              b.seq === msg.seq ? { ...b, commentary: msg.commentary } : b
            )
          );
          return;
        }

        if (msg.type === "chat") {
          setChatMessages((prev) => {
            if (prev.some((m) => m.id === msg.message.id)) return prev;
            return [...prev, msg.message].slice(-100);
          });
          return;
        }

        if (msg.type === "leaderboard") {
          setLeaderboard(msg.leaderboard);
          return;
        }

        if (msg.type === "innings_summary") {
          setSummaries((prev) => {
            const without = prev.filter(
              (s) => s.innings !== msg.summary.innings
            );
            return [...without, msg.summary].sort(
              (a, b) => a.innings - b.innings
            );
          });
          return;
        }

        if (msg.type === "reset") {
          lastSeqRef.current = 0;
          setBalls([]);
          setSummaries([]);
          setMatch({ ...msg.match, scoreboard: msg.scoreboard });
        }
      };

      ws.onclose = () => {
        if (cancelled) return;
        setConnectionState(navigator.onLine ? "reconnecting" : "offline");
        const delay = Math.min(5000, 500 * Math.pow(1.6, attempt));
        attempt += 1;
        reconnectTimer = window.setTimeout(connectWs, delay);
      };

      ws.onerror = () => {
        ws?.close();
      };
    }

    const handleOnline = () => {
      if (ws?.readyState !== WebSocket.OPEN) {
        attempt = 0;
        connectWs();
      }
    };
    const handleOffline = () => {
      setConnectionState("offline");
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    void loadInitial();

    return () => {
      cancelled = true;
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
      if (reconnectTimer !== null) window.clearTimeout(reconnectTimer);
      ws?.close();
    };
  }, [matchId]);

  return {
    match,
    balls,
    leaderboard,
    chatMessages,
    summaries,
    loading,
    error,
    usingCachedSnapshot,
    connectionState,
  };
}
