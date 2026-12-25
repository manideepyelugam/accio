import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from "react";
import type { Ball, Prediction, PredictionBucket, PublicUser } from "@krikbuzz/shared";
import { api, ApiError } from "./api";
import { AuthDialog } from "./components/AuthDialog";
import { useMatchStream } from "./hooks/useMatchStream";

const MATCH_ID = "demo";
const TOKEN_KEY = "krikbuzz:token";

type TabId = "feed" | "predict" | "leaderboard" | "chat" | "ask";

const TABS: Array<{ id: TabId; label: string }> = [
  { id: "feed", label: "Feed" },
  { id: "predict", label: "Predict" },
  { id: "leaderboard", label: "Board" },
  { id: "chat", label: "Chat" },
  { id: "ask", label: "Ask AI" },
];

const QUICK_QUESTIONS = [
  "Who is the top scorer?",
  "Who has the most wickets?",
  "What is the run rate?",
  "How many fours and sixes?",
];

function badgeInfo(ball: Ball): { label: string; className: string } {
  if (ball.isWicket) return { label: "W", className: "wicket" };
  if (ball.extraType === "wide") return { label: `${ball.totalRuns}wd`, className: "extra" };
  if (ball.extraType === "noball") return { label: `${ball.totalRuns}nb`, className: "extra" };
  if (ball.extraType === "legbye") return { label: `${ball.totalRuns}lb`, className: "extra" };
  if (ball.extraType === "bye") return { label: `${ball.totalRuns}b`, className: "extra" };
  if (ball.runsBatter === 6) return { label: "6", className: "six" };
  if (ball.runsBatter === 4) return { label: "4", className: "four" };
  return { label: String(ball.totalRuns), className: "" };
}

export function App() {
  const [activeTab, setActiveTab] = useState<TabId>("feed");
  const tabRefs = useRef<Record<TabId, HTMLButtonElement | null>>({
    feed: null,
    predict: null,
    leaderboard: null,
    chat: null,
    ask: null,
  });

  const [token, setToken] = useState<string | null>(() =>
    localStorage.getItem(TOKEN_KEY)
  );
  const [user, setUser] = useState<PublicUser | null>(null);
  const [authOpen, setAuthOpen] = useState(false);

  const [wicketAlerts, setWicketAlerts] = useState(false);
  const stream = useMatchStream(MATCH_ID, wicketAlerts);

  // Predictions state
  const [myPredictions, setMyPredictions] = useState<Prediction[]>([]);
  const [predInnings, setPredInnings] = useState(1);
  const [predOver, setPredOver] = useState(2);
  const [predBucket, setPredBucket] = useState<PredictionBucket>("6-10");
  const [predStatus, setPredStatus] = useState<{ kind: "success" | "error"; text: string } | null>(null);
  const [predSubmitting, setPredSubmitting] = useState(false);

  // Chat state
  const [chatText, setChatText] = useState("");
  const [chatError, setChatError] = useState<string | null>(null);
  const [chatSending, setChatSending] = useState(false);

  // Ask AI state
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [askError, setAskError] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [listening, setListening] = useState(false);

  const speechSupported =
    typeof window !== "undefined" &&
    ("SpeechRecognition" in window || "webkitSpeechRecognition" in window);

  // Restore signed-in user session
  useEffect(() => {
    if (!token) {
      setUser(null);
      return;
    }
    api
      .me(token)
      .then((res) => setUser(res.user))
      .catch(() => {
        localStorage.removeItem(TOKEN_KEY);
        setToken(null);
        setUser(null);
      });
  }, [token]);

  // Fetch user's predictions when signed in or leaderboard updates
  useEffect(() => {
    if (!token) {
      setMyPredictions([]);
      return;
    }
    api
      .getMyPredictions(MATCH_ID, token)
      .then((res) => setMyPredictions(res.predictions))
      .catch(() => undefined);
  }, [token, stream.leaderboard]);

  // Default prediction target to the upcoming over of the active innings
  useEffect(() => {
    if (!stream.match) return;
    const sb = stream.match.scoreboard;
    const inn = sb.innings.find((i) => i.innings === sb.currentInnings);
    if (!inn) return;
    setPredInnings(sb.currentInnings);
    const nextOver = Math.min(
      stream.match.oversLimit,
      Math.floor(inn.legalBalls / 6) + 2
    );
    setPredOver(Math.max(1, nextOver));
  }, [stream.match?.scoreboard.currentInnings]);

  function handleTabKeyDown(e: KeyboardEvent<HTMLDivElement>) {
    const idx = TABS.findIndex((t) => t.id === activeTab);
    let nextIdx = idx;
    if (e.key === "ArrowRight") nextIdx = (idx + 1) % TABS.length;
    else if (e.key === "ArrowLeft") nextIdx = (idx - 1 + TABS.length) % TABS.length;
    else if (e.key === "Home") nextIdx = 0;
    else if (e.key === "End") nextIdx = TABS.length - 1;
    else return;

    e.preventDefault();
    const nextTab = TABS[nextIdx].id;
    setActiveTab(nextTab);
    tabRefs.current[nextTab]?.focus();
    tabRefs.current[nextTab]?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  async function toggleWicketAlerts() {
    if (wicketAlerts) {
      setWicketAlerts(false);
      return;
    }
    if (typeof Notification === "undefined") return;
    const perm =
      Notification.permission === "granted"
        ? "granted"
        : await Notification.requestPermission();
    if (perm === "granted") {
      setWicketAlerts(true);
    }
  }

  async function handleSubmitPrediction(e: FormEvent) {
    e.preventDefault();
    setPredStatus(null);
    if (!token) {
      setAuthOpen(true);
      return;
    }
    setPredSubmitting(true);
    try {
      const res = await api.submitPrediction(
        MATCH_ID,
        { innings: predInnings, over: predOver, bucket: predBucket },
        token
      );
      setMyPredictions((prev) => [...prev, res.prediction]);
      setPredStatus({
        kind: "success",
        text: `Locked in ${predBucket} runs for Innings ${predInnings}, Over ${predOver}.`,
      });
    } catch (err) {
      setPredStatus({
        kind: "error",
        text: err instanceof ApiError ? err.message : "Could not save prediction",
      });
    } finally {
      setPredSubmitting(false);
    }
  }

  async function handleSendChat(e: FormEvent) {
    e.preventDefault();
    setChatError(null);
    if (!token) {
      setAuthOpen(true);
      return;
    }
    const text = chatText.trim();
    if (!text) return;
    setChatSending(true);
    try {
      await api.postChat(MATCH_ID, text, token);
      setChatText("");
    } catch (err) {
      if (err instanceof ApiError && err.status === 422) {
        setChatError(`Moderation blocked message: ${err.message}`);
      } else if (err instanceof ApiError && err.status === 429) {
        setChatError(`Slow down! ${err.message}`);
      } else {
        setChatError(err instanceof Error ? err.message : "Failed to send message");
      }
    } finally {
      setChatSending(false);
    }
  }

  async function runAsk(qText: string) {
    const q = qText.trim();
    if (!q) return;
    setAskError(null);
    setAsking(true);
    try {
      const res = await api.askMatch(MATCH_ID, q);
      setAnswer(res.answer);
    } catch (err) {
      setAskError(err instanceof Error ? err.message : "Could not ask the match");
    } finally {
      setAsking(false);
    }
  }

  function handleVoiceAsk() {
    type SpeechCtor = new () => {
      lang: string;
      interimResults: boolean;
      maxAlternatives: number;
      onresult: (e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void;
      onerror: () => void;
      onend: () => void;
      start: () => void;
    };
    const w = window as unknown as {
      SpeechRecognition?: SpeechCtor;
      webkitSpeechRecognition?: SpeechCtor;
    };
    const Ctor = w.SpeechRecognition ?? w.webkitSpeechRecognition;
    if (!Ctor) return;

    const rec = new Ctor();
    rec.lang = "en-IN";
    rec.interimResults = false;
    rec.maxAlternatives = 1;
    setListening(true);
    rec.onresult = (event) => {
      const transcript = event.results[0]?.[0]?.transcript ?? "";
      if (transcript) {
        setQuestion(transcript);
        void runAsk(transcript);
      }
    };
    rec.onerror = () => setListening(false);
    rec.onend = () => setListening(false);
    rec.start();
  }

  const sb = stream.match?.scoreboard;
  const activeInnings =
    sb?.innings.find((i) => i.innings === sb.currentInnings) ?? sb?.innings[0];
  const recentBalls = [...stream.balls].reverse();
  const statusLabel =
    stream.connectionState === "live"
      ? "Live"
      : stream.connectionState === "reconnecting"
      ? "Reconnecting"
      : stream.connectionState === "offline"
      ? "Offline"
      : "Connecting";

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="brand">
          <div className="brand-mark" aria-hidden="true">K</div>
          <h1 className="brand-title">Krikbuzz Live</h1>
        </div>
        <div className="topbar-actions">
          <span
            className={`status-pill ${stream.connectionState}`}
            role="status"
            aria-live="polite"
          >
            <span className="status-dot" aria-hidden="true" />
            {statusLabel}
          </span>
          {typeof Notification !== "undefined" && (
            <button
              type="button"
              className={`btn btn-sm ${wicketAlerts ? "btn-active" : ""}`}
              onClick={toggleWicketAlerts}
              aria-pressed={wicketAlerts}
            >
              {wicketAlerts ? "Wicket alerts on" : "Wicket alerts"}
            </button>
          )}
          {user ? (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                localStorage.removeItem(TOKEN_KEY);
                setToken(null);
                setUser(null);
              }}
            >
              {user.name} · Sign out
            </button>
          ) : (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => setAuthOpen(true)}
            >
              Sign in
            </button>
          )}
        </div>
      </header>

      {stream.usingCachedSnapshot && (
        <div className="banner warn" role="status">
          Showing last saved offline scorecard. Live updates will resume automatically when back online.
        </div>
      )}

      {stream.error && (
        <div className="banner error" role="alert">
          {stream.error}
        </div>
      )}

      <main>
        {/* Live Scoreboard */}
        <section className="card scoreboard" aria-label="Live scoreboard">
          {stream.loading ? (
            <p className="empty-state">Loading live match scorecard...</p>
          ) : stream.match && activeInnings ? (
            <>
              <div className="score-header">
                <span>{stream.match.title}</span>
                <span>
                  Innings {sb?.currentInnings} of 2 · {stream.match.oversLimit} ov limit
                </span>
              </div>

              <div className="score-main" aria-live="polite" aria-atomic="true">
                <div>
                  <p className="score-team">{activeInnings.battingTeam}</p>
                  <div className="score-figure">
                    {activeInnings.runs}/{activeInnings.wickets}
                  </div>
                </div>
                <div className="score-meta">
                  <span>
                    Overs <strong>{activeInnings.overs}</strong>
                  </span>
                  <span>
                    RR <strong>{activeInnings.runRate.toFixed(2)}</strong>
                  </span>
                  {sb?.target !== null && (
                    <span>
                      Target <strong>{sb?.target}</strong>
                    </span>
                  )}
                </div>
              </div>

              {sb?.resultText && (
                <p className="score-result">{sb.resultText}</p>
              )}

              {activeInnings.batters.length > 0 && (
                <div className="innings-chips">
                  {activeInnings.batters.slice(-2).map((b) => (
                    <span className="mini-stat" key={b.name}>
                      <strong>{b.name}</strong> {b.runs}({b.balls})
                    </span>
                  ))}
                  {activeInnings.bowlers.slice(-1).map((bw) => (
                    <span className="mini-stat" key={bw.name}>
                      <strong>{bw.name}</strong> {bw.wickets}/{bw.runsConceded} ({bw.overs})
                    </span>
                  ))}
                </div>
              )}

              {stream.summaries.length > 0 && (
                <div className="summary-box" aria-label="AI innings summary">
                  {stream.summaries.map((sum) => (
                    <div key={sum.innings}>
                      <h3>Innings {sum.innings} AI Highlights</h3>
                      <ul>
                        {sum.highlights.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <p className="empty-state">No live match found yet.</p>
          )}
        </section>

        {/* Tabs */}
        <div
          className="tablist"
          role="tablist"
          aria-label="Match centre sections"
          onKeyDown={handleTabKeyDown}
        >
          {TABS.map((t) => {
            const selected = activeTab === t.id;
            return (
              <button
                key={t.id}
                ref={(el) => {
                  tabRefs.current[t.id] = el;
                }}
                id={`tab-${t.id}`}
                type="button"
                role="tab"
                className="tab-btn"
                aria-selected={selected}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(t.id)}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* Feed Panel */}
        <div
          role="tabpanel"
          aria-labelledby="tab-feed"
          hidden={activeTab !== "feed"}
        >
          <section className="card">
            {recentBalls.length === 0 ? (
              <p className="empty-state">
                Waiting for the first delivery of the match...
              </p>
            ) : (
              <ul className="ball-list" aria-label="Ball by ball feed">
                {recentBalls.slice(0, 40).map((b) => {
                  const badge = badgeInfo(b);
                  return (
                    <li className="ball-item" key={`${b.innings}-${b.seq}`}>
                      <div className={`ball-badge ${badge.className}`}>
                        {badge.label}
                      </div>
                      <div>
                        <div className="ball-meta">
                          <span>
                            Inn {b.innings} · {b.overNumber}.{b.ballInOver}
                          </span>
                          <span>#{b.seq}</span>
                        </div>
                        <p className="ball-text">
                          <strong>{b.bowler}</strong> to{" "}
                          <strong>{b.batsman}</strong>
                          {b.isWicket
                            ? ` — WICKET (${b.wicketKind ?? "out"})`
                            : b.extraType
                            ? ` — ${b.totalRuns} (${b.extraType})`
                            : ` — ${b.runsBatter} run${b.runsBatter === 1 ? "" : "s"}`}
                        </p>
                        {b.commentary && (
                          <p className="ball-commentary">{b.commentary}</p>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </div>

        {/* Predict Panel */}
        <div
          role="tabpanel"
          aria-labelledby="tab-predict"
          hidden={activeTab !== "predict"}
        >
          <section className="card">
            <p style={{ margin: "0 0 0.7rem", color: "var(--muted)", fontSize: "0.86rem" }}>
              Predict total runs in an upcoming over before its first ball is bowled.
              Exact bucket: <strong>+10 pts</strong> · Adjacent bucket: <strong>+3 pts</strong>.
            </p>

            {predStatus && (
              <div
                className={`banner ${predStatus.kind}`}
                role={predStatus.kind === "error" ? "alert" : "status"}
              >
                {predStatus.text}
              </div>
            )}

            <form onSubmit={handleSubmitPrediction}>
              <div className="field-row">
                <div className="field">
                  <label htmlFor="pred-innings">Innings</label>
                  <select
                    id="pred-innings"
                    className="input"
                    value={predInnings}
                    onChange={(e) => setPredInnings(Number(e.target.value))}
                  >
                    <option value={1}>Innings 1</option>
                    <option value={2}>Innings 2</option>
                  </select>
                </div>
                <div className="field">
                  <label htmlFor="pred-over">Over #</label>
                  <input
                    id="pred-over"
                    className="input"
                    type="number"
                    min={1}
                    max={stream.match?.oversLimit ?? 20}
                    value={predOver}
                    onChange={(e) => setPredOver(Number(e.target.value))}
                  />
                </div>
              </div>

              <div className="bucket-grid" role="group" aria-label="Runs bucket">
                {(["0-5", "6-10", "11+"] as const).map((bucket) => (
                  <button
                    key={bucket}
                    type="button"
                    className={`bucket-btn ${predBucket === bucket ? "selected" : ""}`}
                    aria-pressed={predBucket === bucket}
                    onClick={() => setPredBucket(bucket)}
                  >
                    {bucket} runs
                  </button>
                ))}
              </div>

              <button
                type="submit"
                className="btn btn-primary"
                style={{ width: "100%" }}
                disabled={predSubmitting}
              >
                {user
                  ? predSubmitting
                    ? "Locking prediction..."
                    : "Lock prediction"
                  : "Sign in to predict"}
              </button>
            </form>

            {myPredictions.length > 0 && (
              <div className="table-wrap" style={{ marginTop: "1rem" }}>
                <table>
                  <thead>
                    <tr>
                      <th>Innings</th>
                      <th>Over</th>
                      <th>Bucket</th>
                      <th>Points</th>
                    </tr>
                  </thead>
                  <tbody>
                    {myPredictions.map((p) => (
                      <tr key={p.id}>
                        <td>{p.innings}</td>
                        <td>{p.overNumber}</td>
                        <td>{p.bucket}</td>
                        <td>
                          {p.pointsAwarded === null ? "Pending" : `${p.pointsAwarded} pts`}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        {/* Leaderboard Panel */}
        <div
          role="tabpanel"
          aria-labelledby="tab-leaderboard"
          hidden={activeTab !== "leaderboard"}
        >
          <section className="card">
            {stream.leaderboard.length === 0 ? (
              <p className="empty-state">
                No predictions scored yet. Lock a prediction in the Predict tab to climb the board!
              </p>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>Fan</th>
                      <th>Pts</th>
                      <th>Exact</th>
                      <th>Near</th>
                    </tr>
                  </thead>
                  <tbody>
                    {stream.leaderboard.map((row) => (
                      <tr key={row.userId}>
                        <td>{row.rank}</td>
                        <td>{row.userName}</td>
                        <td>
                          <strong>{row.points}</strong>
                        </td>
                        <td>{row.correctPredictions}</td>
                        <td>{row.adjacentPredictions}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </div>

        {/* Chat Panel */}
        <div
          role="tabpanel"
          aria-labelledby="tab-chat"
          hidden={activeTab !== "chat"}
        >
          <section className="card">
            <div className="chat-log" aria-live="polite" aria-label="Fan chat messages">
              {stream.chatMessages.length === 0 ? (
                <p className="empty-state">No messages yet. Say hi to the stadium!</p>
              ) : (
                stream.chatMessages.map((m) => (
                  <div className="chat-msg" key={m.id}>
                    <div className="chat-head">
                      <strong>{m.userName}</strong>
                      <span>
                        {new Date(m.createdAt).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </span>
                    </div>
                    <p className="chat-body">{m.text}</p>
                  </div>
                ))
              )}
            </div>

            {chatError && (
              <div className="banner error" role="alert">
                {chatError}
              </div>
            )}

            <form className="row-form" onSubmit={handleSendChat}>
              <label htmlFor="chat-input" className="sr-only">
                Send a message to fan chat
              </label>
              <input
                id="chat-input"
                className="input"
                type="text"
                maxLength={400}
                placeholder={user ? "Cheer for your team..." : "Sign in to chat"}
                value={chatText}
                onChange={(e) => setChatText(e.target.value)}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={chatSending}
              >
                {user ? "Send" : "Sign in"}
              </button>
            </form>
          </section>
        </div>

        {/* Ask AI Panel */}
        <div
          role="tabpanel"
          aria-labelledby="tab-ask"
          hidden={activeTab !== "ask"}
        >
          <section className="card">
            <p style={{ margin: "0 0 0.6rem", color: "var(--muted)", fontSize: "0.86rem" }}>
              Grounded strictly in recorded ball-by-ball data. Never invents a stat.
            </p>
            <form
              className="row-form"
              onSubmit={(e) => {
                e.preventDefault();
                void runAsk(question);
              }}
            >
              <label htmlFor="ask-input" className="sr-only">
                Ask a question about the match
              </label>
              <input
                id="ask-input"
                className="input"
                type="text"
                placeholder="Ask e.g. who is the top scorer?"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
              />
              {speechSupported && (
                <button
                  type="button"
                  className={`btn ${listening ? "btn-active" : ""}`}
                  onClick={handleVoiceAsk}
                  aria-label="Ask by voice"
                >
                  {listening ? "Listening..." : "Mic"}
                </button>
              )}
              <button type="submit" className="btn btn-primary" disabled={asking}>
                {asking ? "..." : "Ask"}
              </button>
            </form>

            <div className="ask-chips">
              {QUICK_QUESTIONS.map((q) => (
                <button
                  key={q}
                  type="button"
                  className="btn btn-sm"
                  onClick={() => {
                    setQuestion(q);
                    void runAsk(q);
                  }}
                >
                  {q}
                </button>
              ))}
            </div>

            {askError && (
              <div className="banner error" role="alert">
                {askError}
              </div>
            )}

            {answer && (
              <div className="answer-card" role="status" aria-live="polite">
                {answer}
              </div>
            )}
          </section>
        </div>
      </main>

      <AuthDialog
        open={authOpen}
        onClose={() => setAuthOpen(false)}
        onSuccess={(newToken, newUser) => {
          localStorage.setItem(TOKEN_KEY, newToken);
          setToken(newToken);
          setUser(newUser);
        }}
      />
    </div>
  );
}
