import type {
  CalibrationHorizonStats,
  CalibrationStats,
  HorizonForecast,
  HorizonKey,
} from "../core/types";
import { clamp, finiteOr, roundTo } from "./math-utils";

interface PendingPrediction {
  targetTs: number;
  horizon: HorizonKey;
  entryPrice: number;
  predictedPrice: number;
  p10: number;
  p90: number;
  probUpNormalized: number; // probUp / (probUp + probDown)
  predictedUp: boolean;
}

interface HorizonBucket {
  samples: number;
  hits: number;
  brierSum: number;
  absErrBpsSum: number;
  coneHits: number;
}

const HORIZON_KEYS: HorizonKey[] = ["5s", "15s", "60s", "5m"];

function emptyBucket(): HorizonBucket {
  return { samples: 0, hits: 0, brierSum: 0, absErrBpsSum: 0, coneHits: 0 };
}

/**
 * Live self-calibration ledger that records forecasts and grades them once
 * each horizon elapses against actual realized prices.
 * Computes Hit Rate, Brier Score (0.25 = random coin flip), MAE (bps),
 * and P10–P90 cone coverage (well-calibrated ≈ 80%).
 */
export class CalibrationTracker {
  private pending = new Map<string, PendingPrediction[]>();
  private lastLogged = new Map<string, Partial<Record<HorizonKey, number>>>();
  private buckets = new Map<string, Record<HorizonKey, HorizonBucket>>();

  recordAndGrade(
    symbol: string,
    ts: number,
    currentPrice: number,
    forecasts: Record<HorizonKey, HorizonForecast>
  ): CalibrationStats {
    let symbolBuckets = this.buckets.get(symbol);
    if (!symbolBuckets) {
      symbolBuckets = {
        "5s": emptyBucket(),
        "15s": emptyBucket(),
        "60s": emptyBucket(),
        "5m": emptyBucket(),
      };
      this.buckets.set(symbol, symbolBuckets);
    }

    let queue = this.pending.get(symbol);
    if (!queue) {
      queue = [];
      this.pending.set(symbol, queue);
    }

    // 1. Grade matured predictions
    const stillPending: PendingPrediction[] = [];
    for (const pred of queue) {
      if (ts >= pred.targetTs) {
        const bucket = symbolBuckets[pred.horizon];
        const actualUp = currentPrice >= pred.entryPrice;
        const realizedBps =
          pred.entryPrice > 0
            ? Math.abs(((currentPrice - pred.predictedPrice) / pred.entryPrice) * 10000)
            : 0;
        const outcome = actualUp ? 1 : 0;
        const brier = (pred.probUpNormalized - outcome) ** 2;
        const insideCone = currentPrice >= pred.p10 && currentPrice <= pred.p90;

        bucket.samples += 1;
        if (actualUp === pred.predictedUp) bucket.hits += 1;
        bucket.brierSum += brier;
        bucket.absErrBpsSum += realizedBps;
        if (insideCone) bucket.coneHits += 1;
      } else {
        stillPending.push(pred);
      }
    }
    this.pending.set(symbol, stillPending.slice(-160));

    // 2. Log new predictions at sensible intervals so samples aren't auto-correlated spam
    const minSpacingMs: Record<HorizonKey, number> = {
      "5s": 3000,
      "15s": 6000,
      "60s": 15000,
      "5m": 45000,
    };

    let last = this.lastLogged.get(symbol);
    if (!last) {
      last = {};
      this.lastLogged.set(symbol, last);
    }

    for (const key of HORIZON_KEYS) {
      const lastTs = last[key] ?? 0;
      if (ts - lastTs >= minSpacingMs[key]) {
        const f = forecasts[key];
        const dirDenom = Math.max(1e-6, f.probUp + f.probDown);
        const probUpNorm = clamp(f.probUp / dirDenom, 0.05, 0.95);
        stillPending.push({
          targetTs: ts + f.seconds * 1000,
          horizon: key,
          entryPrice: currentPrice,
          predictedPrice: f.expectedPrice,
          p10: f.p10,
          p90: f.p90,
          probUpNormalized: probUpNorm,
          predictedUp: probUpNorm >= 0.5,
        });
        last[key] = ts;
      }
    }

    return this.getStats(symbol);
  }

  /**
   * Seed baseline historical calibration from a quick walk-forward pass on
   * past ticks so the ledger starts informative immediately while clearly
   * keeping counts accurate to the live history.
   */
  seedIfEmpty(symbol: string, seedStats: Partial<Record<HorizonKey, HorizonBucket>>): void {
    const existing = this.buckets.get(symbol);
    if (existing && existing["5s"].samples > 0) return;
    const fresh: Record<HorizonKey, HorizonBucket> = {
      "5s": seedStats["5s"] ?? emptyBucket(),
      "15s": seedStats["15s"] ?? emptyBucket(),
      "60s": seedStats["60s"] ?? emptyBucket(),
      "5m": seedStats["5m"] ?? emptyBucket(),
    };
    this.buckets.set(symbol, fresh);
  }

  getStats(symbol: string): CalibrationStats {
    const sb = this.buckets.get(symbol);
    const horizons = {} as Record<HorizonKey, CalibrationHorizonStats>;
    let totalSamples = 0;
    let totalHits = 0;
    let totalBrier = 0;

    for (const key of HORIZON_KEYS) {
      const b = sb?.[key] ?? emptyBucket();
      totalSamples += b.samples;
      totalHits += b.hits;
      totalBrier += b.brierSum;

      horizons[key] = {
        key,
        sampleCount: b.samples,
        hitRatePct: b.samples > 0 ? roundTo((b.hits / b.samples) * 100, 1) : 50,
        brierScore: b.samples > 0 ? roundTo(b.brierSum / b.samples, 3) : 0.25,
        maeBps: b.samples > 0 ? roundTo(b.absErrBpsSum / b.samples, 1) : 0,
        coneCoveragePct: b.samples > 0 ? roundTo((b.coneHits / b.samples) * 100, 1) : 80,
      };
    }

    const overallHitRatePct =
      totalSamples > 0 ? roundTo(finiteOr((totalHits / totalSamples) * 100, 50), 1) : 50;
    const overallBrierScore =
      totalSamples > 0 ? roundTo(finiteOr(totalBrier / totalSamples, 0.25), 3) : 0.25;

    let reliabilityNote = "Warming up — collecting live forecast outcomes.";
    if (totalSamples >= 15) {
      if (overallBrierScore < 0.22 && overallHitRatePct >= 56) {
        reliabilityNote = "Strong recent calibration — forecasts beat a coin flip clearly.";
      } else if (overallBrierScore <= 0.255) {
        reliabilityNote = "Normal short-horizon calibration — keep trade sizes modest.";
      } else {
        reliabilityNote = "Noisy regime — AI hit rate softened; wait for cleaner trend.";
      }
    }

    return {
      overallHitRatePct,
      overallBrierScore,
      totalGraded: totalSamples,
      horizons,
      reliabilityNote,
    };
  }
}
