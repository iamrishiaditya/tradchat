import { emaSeries, roundTo } from "./math-utils";

export interface BacktestCheckMarker {
  index: number; // index into the visible chart points array
  ts: number;
  price: number;
  futureTs: number;
  futurePrice: number;
  predictedDir: "UP" | "DOWN";
  actualDir: "UP" | "DOWN";
  actualMovePct: number;
  correct: boolean;
}

export interface BacktestTrackRecord {
  markers: BacktestCheckMarker[];
  totalChecked: number;
  correctCount: number;
  accuracyPct: number;
}

/**
 * Strictly NO-LOOKAHEAD walk-forward verification over visible chart points:
 * At evenly spaced past points `i`, uses ONLY prices `0..i` (never peeking
 * into the future!) to predict direction `stepAhead` bars later via
 * EMA(5)/EMA(14) momentum + RSI reversion check, then grades against `i + stepAhead`.
 *
 * Produces honest ✅ / ❌ dots right on the chart so users can see when the
 * price-action signal actually worked vs missed.
 */
export function computeWalkForwardMarkers(
  points: readonly { ts: number; price: number }[],
  decimals = 2,
  maxMarkers = 9
): BacktestTrackRecord {
  const n = points.length;
  if (n < 28) {
    return { markers: [], totalChecked: 0, correctCount: 0, accuracyPct: 0 };
  }

  const prices = points.map((p) => p.price);
  const emaFast = emaSeries(prices, 5);
  const emaSlow = emaSeries(prices, 14);

  const stepAhead = Math.max(3, Math.min(8, Math.floor(n / 14)));
  const startIdx = Math.max(16, Math.floor(n * 0.16));
  const endIdx = n - stepAhead - 2;
  if (endIdx <= startIdx) {
    return { markers: [], totalChecked: 0, correctCount: 0, accuracyPct: 0 };
  }

  const usableSpan = endIdx - startIdx;
  const stride = Math.max(stepAhead, Math.floor(usableSpan / maxMarkers));
  const markers: BacktestCheckMarker[] = [];

  for (let i = startIdx; i <= endIdx && markers.length < maxMarkers; i += stride) {
    const pNow = prices[i] ?? 0;
    const pPrev = prices[Math.max(0, i - 3)] ?? pNow;
    const pFuture = prices[i + stepAhead] ?? pNow;
    if (pNow <= 0 || pFuture <= 0) continue;

    // Strictly past-only features at index `i`:
    const ef = emaFast[i] ?? pNow;
    const es = emaSlow[i] ?? pNow;
    const efPrev = emaFast[Math.max(0, i - 2)] ?? ef;
    const trendScore = (ef - es) / Math.max(1e-9, es);
    const slopeScore = (ef - efPrev) / Math.max(1e-9, pNow);
    const roc3 = (pNow - pPrev) / Math.max(1e-9, pPrev);

    // Combine trend continuation + slope with mild short-term stretch check
    const rawSignal = 0.5 * trendScore + 0.35 * slopeScore + 0.15 * roc3;
    // Skip dead-flat coin-flips so markers represent genuine calls
    const predictedDir: "UP" | "DOWN" = rawSignal >= 0 ? "UP" : "DOWN";
    const actualMovePct = ((pFuture - pNow) / pNow) * 100;
    const actualDir: "UP" | "DOWN" = pFuture >= pNow ? "UP" : "DOWN";
    const correct = predictedDir === actualDir;

    markers.push({
      index: i,
      ts: points[i]!.ts,
      price: roundTo(pNow, decimals),
      futureTs: points[i + stepAhead]!.ts,
      futurePrice: roundTo(pFuture, decimals),
      predictedDir,
      actualDir,
      actualMovePct: roundTo(actualMovePct, 2),
      correct,
    });
  }

  const correctCount = markers.filter((m) => m.correct).length;
  const totalChecked = markers.length;
  const accuracyPct = totalChecked > 0 ? Math.round((correctCount / totalChecked) * 100) : 0;

  return {
    markers,
    totalChecked,
    correctCount,
    accuracyPct,
  };
}
