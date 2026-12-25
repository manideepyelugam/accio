import {
  computeScoreboard,
  type Ball,
  type BatterStats,
  type BowlerStats,
  type InningsSummary,
  type Match,
  type Scoreboard,
} from "@krikbuzz/shared";
import type { Store } from "../db/index.js";
import type { MatchEventBus } from "../events.js";
import type { LlmClient } from "./llmClient.js";

export interface ModerationResult {
  allowed: boolean;
  reason?: string;
}

const ABUSIVE_PATTERNS: RegExp[] = [
  /\b(idiot|moron|stupid|loser|scumbag|trash|garbage|clown|shut\s*up)\b/i,
  /\b(fuck|shit|bitch|asshole|bastard|dick|cunt|slut|whore)\b/i,
  /\b(kill\s+yourself|kys|die\s+you|hate\s+you|go\s+to\s+hell|murder)\b/i,
  /\b(scam|phishing|free\s+crypto|click\s+here\s+to\s+win)\b/i,
  /(.)\1{9,}/i, // extreme character spam
];

const UNANSWERABLE_PATTERNS: RegExp[] = [
  /\b(weather|rain|temperature|humidity|forecast|cloud|wind)\b/i,
  /\b(pitch\s+report|stadium|venue|city|crowd\s+size|capacity|attendance)\b/i,
  /\b(umpire|referee|commentator|coach|captain|toss)\b/i,
  /\b(salary|net\s+worth|age|birthday|wife|height|career|ipl|world\s+cup|ranking|previous\s+match|last\s+year|history)\b/i,
  /\b(who\s+will\s+win|predict|next\s+ball|will\s+.*\s+win|odds|betting)\b/i,
  /\b(president|capital|stock|bitcoin|recipe|movie|code)\b/i,
];

function extractNumbers(text: string): string[] {
  return text.match(/\b\d+(?:\.\d+)?\b/g) ?? [];
}

function buildDeterministicCommentary(ball: Ball): string {
  const overLabel = `${ball.overNumber}.${ball.ballInOver}`;
  if (ball.isWicket) {
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: OUT! ${ball.dismissedPlayer ?? ball.batsman} dismissed (${ball.wicketKind ?? "wicket"}).`;
  }
  if (ball.extraType === "wide") {
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: Wide ball, ${ball.runsExtras} extra run added.`;
  }
  if (ball.extraType === "noball") {
    const batNote = ball.runsBatter > 0 ? ` plus ${ball.runsBatter} off the bat` : "";
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: No-ball! ${ball.totalRuns} run${ball.totalRuns === 1 ? "" : "s"}${batNote}.`;
  }
  if (ball.extraType === "legbye" || ball.extraType === "bye") {
    const label = ball.extraType === "legbye" ? "leg-bye" : "bye";
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: ${ball.runsExtras} ${label}.`;
  }
  if (ball.runsBatter === 6) {
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: SIX! Dispatched over the ropes for 6 runs.`;
  }
  if (ball.runsBatter === 4) {
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: FOUR! Driven cleanly to the boundary for 4 runs.`;
  }
  if (ball.runsBatter === 0) {
    return `${overLabel} ${ball.bowler} to ${ball.batsman}: Dot ball, no run.`;
  }
  return `${overLabel} ${ball.bowler} to ${ball.batsman}: ${ball.runsBatter} run${ball.runsBatter === 1 ? "" : "s"} taken.`;
}

function pickTopBatter(batters: BatterStats[]): BatterStats | null {
  if (batters.length === 0) return null;
  return [...batters].sort((a, b) => {
    if (b.runs !== a.runs) return b.runs - a.runs;
    return a.balls - b.balls;
  })[0];
}

function pickTopBowler(bowlers: BowlerStats[]): BowlerStats | null {
  if (bowlers.length === 0) return null;
  return [...bowlers].sort((a, b) => {
    if (b.wickets !== a.wickets) return b.wickets - a.wickets;
    return a.runsConceded - b.runsConceded;
  })[0];
}

function buildDeterministicSummary(
  match: Match,
  scoreboard: Scoreboard,
  inningsNumber: number
): string[] {
  const inn = scoreboard.innings.find((i) => i.innings === inningsNumber);
  if (!inn) {
    return [`Innings ${inningsNumber} has no recorded deliveries yet.`];
  }

  const topBatter = pickTopBatter(inn.batters);
  const topBowler = pickTopBowler(inn.bowlers);

  const h1 = `${inn.battingTeam} finished innings ${inningsNumber} at ${inn.runs}/${inn.wickets} in ${inn.overs} overs (RR ${inn.runRate}).`;
  const h2 = topBatter
    ? `Top scorer: ${topBatter.name} with ${topBatter.runs} runs off ${topBatter.balls} balls (${topBatter.fours} fours, ${topBatter.sixes} sixes).`
    : `No batter statistics recorded in innings ${inningsNumber}.`;
  const h3 = topBowler
    ? `Best bowler: ${topBowler.name} with ${topBowler.wickets} wicket${topBowler.wickets === 1 ? "" : "s"} for ${topBowler.runsConceded} runs in ${topBowler.overs} overs (economy ${topBowler.economy}).`
    : `${inn.bowlingTeam} conceded ${inn.extras.total} extras in innings ${inningsNumber}.`;

  void match;
  return [h1, h2, h3];
}

export class AiService {
  private readonly generatedSummaries = new Set<string>();

  constructor(
    private readonly store: Store,
    private readonly eventBus: MatchEventBus,
    private readonly llm: LlmClient
  ) {}

  attachLiveListeners(): () => void {
    const offBall = this.eventBus.onBall(({ matchId, ball, scoreboard }) => {
      // Never block the live ball feed: run commentary and innings summary asynchronously.
      void this.handleBallCommentary(matchId, ball);
      void this.maybeGenerateInningsSummary(matchId, ball.innings, scoreboard);
    });
    const offReset = this.eventBus.onMatchReset(({ matchId }) => {
      for (const key of Array.from(this.generatedSummaries)) {
        if (key.startsWith(`${matchId}:`)) {
          this.generatedSummaries.delete(key);
        }
      }
    });
    return () => {
      offBall();
      offReset();
    };
  }

  async moderateMessage(text: string): Promise<ModerationResult> {
    const trimmed = text.trim();
    if (!trimmed) {
      return { allowed: false, reason: "Message cannot be empty." };
    }

    for (const pattern of ABUSIVE_PATTERNS) {
      if (pattern.test(trimmed)) {
        return {
          allowed: false,
          reason: "Message blocked by moderation policy for abusive or spam content.",
        };
      }
    }

    if (this.llm.enabled) {
      const verdict = await this.llm.generate({
        systemInstruction:
          "You are a strict live sports chat moderator. Reply with ONLY one word: ALLOW or BLOCK. Block insults, slurs, harassment, threats, hate speech, profanity, or spam.",
        prompt: `Message: "${trimmed}"`,
        temperature: 0,
        maxOutputTokens: 10,
        timeoutMs: 3500,
      });
      if (verdict && verdict.toUpperCase().includes("BLOCK")) {
        return {
          allowed: false,
          reason: "Message blocked by AI moderation.",
        };
      }
    }

    return { allowed: true };
  }

  async generateBallCommentary(ball: Ball): Promise<string> {
    const fallback = buildDeterministicCommentary(ball);
    if (!this.llm.enabled) return fallback;

    const fact = {
      over: `${ball.overNumber}.${ball.ballInOver}`,
      batsman: ball.batsman,
      bowler: ball.bowler,
      runsBatter: ball.runsBatter,
      runsExtras: ball.runsExtras,
      extraType: ball.extraType,
      totalRuns: ball.totalRuns,
      isWicket: ball.isWicket,
      wicketKind: ball.wicketKind,
      dismissedPlayer: ball.dismissedPlayer,
    };

    const generated = await this.llm.generate({
      systemInstruction:
        "Write exactly ONE energetic cricket commentary sentence using ONLY the provided JSON ball data. Do not invent field positions, shot types not implied by runs, crowd reactions, or match totals.",
      prompt: JSON.stringify(fact),
      temperature: 0.3,
      maxOutputTokens: 60,
      timeoutMs: 3500,
    });

    if (!generated) return fallback;
    const singleLine = generated.replace(/\s+/g, " ").trim();
    // Guardrail: reject commentary that introduces numbers not present in the ball data.
    const allowedNumbers = new Set(extractNumbers(JSON.stringify(fact)));
    const candidateNumbers = extractNumbers(singleLine);
    if (candidateNumbers.some((n) => !allowedNumbers.has(n))) {
      return fallback;
    }
    return singleLine;
  }

  async askMatch(matchId: string, question: string): Promise<string> {
    const match = await this.store.getMatch(matchId);
    if (!match) {
      throw new Error(`Match not found: ${matchId}`);
    }

    const q = question.trim();
    if (!q) {
      return "Please ask a question about the match data.";
    }

    const balls = await this.store.getAllBalls(matchId);
    if (balls.length === 0) {
      return "I cannot answer that yet because no deliveries have been bowled in this match.";
    }

    if (UNANSWERABLE_PATTERNS.some((re) => re.test(q))) {
      return "I can only answer questions based on the recorded ball-by-ball match data (runs, wickets, overs, run rate, extras, batters, and bowlers). That information is not available in the match data.";
    }

    const scoreboard = computeScoreboard(match, balls);
    const allBatters = scoreboard.innings.flatMap((i) => i.batters);
    const allBowlers = scoreboard.innings.flatMap((i) => i.bowlers);
    const topScorer = pickTopBatter(allBatters);
    const topWicketTaker = pickTopBowler(allBowlers);
    const totalFours = balls.filter((b) => b.runsBatter === 4).length;
    const totalSixes = balls.filter((b) => b.runsBatter === 6).length;
    const totalExtras = scoreboard.innings.reduce((s, i) => s + i.extras.total, 0);
    const lastBall = balls[balls.length - 1];
    const currentInn =
      scoreboard.innings.find((i) => i.innings === scoreboard.currentInnings) ??
      scoreboard.innings[scoreboard.innings.length - 1];

    const facts = {
      matchTitle: match.title,
      teamA: match.teamA,
      teamB: match.teamB,
      status: match.status,
      oversLimit: match.oversLimit,
      currentInnings: scoreboard.currentInnings,
      target: scoreboard.target,
      resultText: scoreboard.resultText,
      currentScore: currentInn
        ? {
            battingTeam: currentInn.battingTeam,
            runs: currentInn.runs,
            wickets: currentInn.wickets,
            overs: currentInn.overs,
            runRate: currentInn.runRate,
          }
        : null,
      innings: scoreboard.innings.map((i) => ({
        innings: i.innings,
        battingTeam: i.battingTeam,
        bowlingTeam: i.bowlingTeam,
        runs: i.runs,
        wickets: i.wickets,
        overs: i.overs,
        runRate: i.runRate,
        extras: i.extras,
        batters: i.batters,
        bowlers: i.bowlers,
      })),
      topScorer,
      topWicketTaker,
      totalFours,
      totalSixes,
      totalExtras,
      lastBall: {
        seq: lastBall.seq,
        over: `${lastBall.overNumber}.${lastBall.ballInOver}`,
        batsman: lastBall.batsman,
        bowler: lastBall.bowler,
        totalRuns: lastBall.totalRuns,
        isWicket: lastBall.isWicket,
        wicketKind: lastBall.wicketKind,
        extraType: lastBall.extraType,
      },
    };

    const deterministic = this.answerDeterministically(q, facts, allBatters, allBowlers);

    if (!this.llm.enabled) {
      return deterministic;
    }

    const aiText = await this.llm.generate({
      systemInstruction:
        "You are Krikbuzz Match Q&A. Answer the user's question in 1-2 concise sentences using ONLY the verified FACTS JSON below. NEVER invent or extrapolate a number, name, or fact not in FACTS. If FACTS cannot answer the question, reply with: 'I cannot answer that from the recorded match data.'",
      prompt: `FACTS:\n${JSON.stringify(facts)}\n\nQUESTION: ${q}`,
      temperature: 0,
      maxOutputTokens: 120,
      timeoutMs: 4500,
    });

    if (!aiText) {
      return deterministic;
    }

    // Strict numeric grounding guardrail: every number in the LLM answer must appear in FACTS.
    const factNumbers = new Set(extractNumbers(JSON.stringify(facts)));
    const answerNumbers = extractNumbers(aiText);
    const hasUnverifiedNumber = answerNumbers.some((n) => !factNumbers.has(n));
    if (hasUnverifiedNumber) {
      return deterministic;
    }

    return aiText.trim();
  }

  private answerDeterministically(
    q: string,
    facts: {
      currentScore: {
        battingTeam: string;
        runs: number;
        wickets: number;
        overs: string;
        runRate: number;
      } | null;
      topScorer: BatterStats | null;
      topWicketTaker: BowlerStats | null;
      totalFours: number;
      totalSixes: number;
      totalExtras: number;
      target: number | null;
      resultText: string | null;
      lastBall: {
        seq: number;
        over: string;
        batsman: string;
        bowler: string;
        totalRuns: number;
        isWicket: boolean;
        wicketKind: string | null;
        extraType: string | null;
      };
    },
    allBatters: BatterStats[],
    allBowlers: BowlerStats[]
  ): string {
    const lower = q.toLowerCase();

    if (/top\s*scor|highest\s*run|most\s*run|leading\s*batter|best\s*batter/.test(lower)) {
      if (!facts.topScorer) return "No batting stats are recorded yet.";
      return `The top scorer is ${facts.topScorer.name} with ${facts.topScorer.runs} runs off ${facts.topScorer.balls} balls (${facts.topScorer.fours} fours, ${facts.topScorer.sixes} sixes, SR ${facts.topScorer.strikeRate}).`;
    }

    if (/most\s*wicket|top\s*wicket|best\s*bowler|leading\s*bowler|highest\s*wicket/.test(lower)) {
      if (!facts.topWicketTaker) return "No bowling stats are recorded yet.";
      return `The leading wicket-taker is ${facts.topWicketTaker.name} with ${facts.topWicketTaker.wickets} wicket${facts.topWicketTaker.wickets === 1 ? "" : "s"} for ${facts.topWicketTaker.runsConceded} runs in ${facts.topWicketTaker.overs} overs (economy ${facts.topWicketTaker.economy}).`;
    }

    if (/extra|wide|no.?ball|bye/.test(lower)) {
      return `There have been ${facts.totalExtras} total extra runs conceded so far.`;
    }

    if (/six(es)?\b|6s\b/.test(lower)) {
      return `There have been ${facts.totalSixes} six${facts.totalSixes === 1 ? "" : "es"} hit in this match so far.`;
    }

    if (/four(s)?\b|4s\b|boundar/.test(lower)) {
      return `There have been ${facts.totalFours} four${facts.totalFours === 1 ? "" : "s"} and ${facts.totalSixes} six${facts.totalSixes === 1 ? "" : "es"} hit so far.`;
    }

    if (/target|need\s+to\s+win/.test(lower)) {
      if (facts.target !== null && facts.currentScore) {
        const needed = Math.max(0, facts.target - facts.currentScore.runs);
        return `The target is ${facts.target}. ${facts.currentScore.battingTeam} need ${needed} more run${needed === 1 ? "" : "s"} to win.`;
      }
      return "The target has not been set yet because the first innings is still in progress.";
    }

    if (/result|who\s+won|winner/.test(lower)) {
      if (facts.resultText) return facts.resultText;
      return "The match is still live, so there is no final result yet.";
    }

    if (/last\s+ball|latest\s+ball|recent/.test(lower)) {
      const lb = facts.lastBall;
      const outcome = lb.isWicket
        ? `a wicket (${lb.wicketKind ?? "out"})`
        : `${lb.totalRuns} run${lb.totalRuns === 1 ? "" : "s"}${lb.extraType ? ` (${lb.extraType})` : ""}`;
      return `Last ball (seq ${lb.seq}, over ${lb.over}): ${lb.bowler} to ${lb.batsman} — ${outcome}.`;
    }

    if (/run\s*rate|\brr\b/.test(lower) && facts.currentScore) {
      return `${facts.currentScore.battingTeam}'s current run rate is ${facts.currentScore.runRate} (${facts.currentScore.runs}/${facts.currentScore.wickets} in ${facts.currentScore.overs} overs).`;
    }

    if (/score|runs|wickets|overs|how\s+many/.test(lower) && facts.currentScore) {
      return `Current score: ${facts.currentScore.battingTeam} are ${facts.currentScore.runs}/${facts.currentScore.wickets} in ${facts.currentScore.overs} overs (run rate ${facts.currentScore.runRate}).`;
    }

    // Specific batter/bowler name lookup
    const matchedBatter = allBatters.find((b) => lower.includes(b.name.toLowerCase()));
    if (matchedBatter) {
      return `${matchedBatter.name} has scored ${matchedBatter.runs} runs off ${matchedBatter.balls} balls (${matchedBatter.fours} fours, ${matchedBatter.sixes} sixes, SR ${matchedBatter.strikeRate})${matchedBatter.isOut ? " — out" : " — not out"}.`;
    }
    const matchedBowler = allBowlers.find((b) => lower.includes(b.name.toLowerCase()));
    if (matchedBowler) {
      return `${matchedBowler.name} has figures of ${matchedBowler.wickets}/${matchedBowler.runsConceded} in ${matchedBowler.overs} overs (economy ${matchedBowler.economy}).`;
    }

    return "I cannot answer that from the recorded match data. Try asking about the score, run rate, top scorer, leading wicket-taker, boundaries, extras, target, or a specific player.";
  }

  private async handleBallCommentary(matchId: string, ball: Ball): Promise<void> {
    try {
      const commentary = await this.generateBallCommentary(ball);
      await this.store.updateBallCommentary(matchId, ball.seq, commentary);
      this.eventBus.emitCommentary({ matchId, seq: ball.seq, commentary });
    } catch (err) {
      console.error(`[ai] Commentary generation failed for ${matchId}#${ball.seq}:`, err);
    }
  }

  private async maybeGenerateInningsSummary(
    matchId: string,
    inningsNumber: number,
    scoreboard: Scoreboard
  ): Promise<void> {
    try {
      const match = await this.store.getMatch(matchId);
      if (!match) return;

      const inn = scoreboard.innings.find((i) => i.innings === inningsNumber);
      if (!inn) return;

      const maxLegalBalls = match.oversLimit * 6;
      const isComplete =
        inn.legalBalls >= maxLegalBalls ||
        inn.wickets >= 10 ||
        (inningsNumber === 2 && scoreboard.resultText !== null);
      if (!isComplete) return;

      const key = `${matchId}:${inningsNumber}`;
      if (this.generatedSummaries.has(key)) return;
      this.generatedSummaries.add(key);

      let highlights = buildDeterministicSummary(match, scoreboard, inningsNumber);

      if (this.llm.enabled) {
        const promptFacts = {
          innings: inningsNumber,
          battingTeam: inn.battingTeam,
          bowlingTeam: inn.bowlingTeam,
          runs: inn.runs,
          wickets: inn.wickets,
          overs: inn.overs,
          runRate: inn.runRate,
          topBatter: pickTopBatter(inn.batters),
          topBowler: pickTopBowler(inn.bowlers),
        };
        const aiText = await this.llm.generate({
          systemInstruction:
            "Summarize this cricket innings in exactly 3 short one-line highlights separated by newlines (no bullets or numbering). Use ONLY the numbers and names in the JSON.",
          prompt: JSON.stringify(promptFacts),
          temperature: 0.2,
          maxOutputTokens: 160,
          timeoutMs: 5000,
        });
        if (aiText) {
          const lines = aiText
            .split("\n")
            .map((l) => l.replace(/^[-*•\d.)\s]+/, "").trim())
            .filter(Boolean)
            .slice(0, 3);
          const allowedNumbers = new Set(extractNumbers(JSON.stringify(promptFacts)));
          const safe =
            lines.length === 3 &&
            lines.every((l) =>
              extractNumbers(l).every((n) => allowedNumbers.has(n))
            );
          if (safe) {
            highlights = lines;
          }
        }
      }

      const summary: InningsSummary = {
        matchId,
        innings: inningsNumber,
        highlights,
        generatedAt: new Date().toISOString(),
      };
      await this.store.saveInningsSummary(summary);
      this.eventBus.emitInningsSummary({ matchId, summary });
    } catch (err) {
      console.error(`[ai] Failed to generate innings summary for ${matchId} inn ${inningsNumber}:`, err);
    }
  }
}
