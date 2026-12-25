import type { PredictionBucket } from "./types.js";

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = [
  "0-5",
  "6-10",
  "11+",
];

export function bucketForRuns(runs: number): PredictionBucket {
  if (runs <= 5) return "0-5";
  if (runs <= 10) return "6-10";
  return "11+";
}

/**
 * Scores a prediction after an over completes:
 * - 10 points for exact bucket
 * - 3 points for the adjacent bucket
 * - 0 points otherwise
 */
export function scorePrediction(
  predicted: PredictionBucket,
  actualRuns: number
): number {
  const actual = bucketForRuns(actualRuns);
  if (predicted === actual) return 10;

  const predIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actual);
  if (Math.abs(predIdx - actualIdx) === 1) return 3;

  return 0;
}
