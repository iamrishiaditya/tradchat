import type {
  ForecastConePoint,
  GarchResult,
  HorizonForecast,
  HorizonKey,
  HurstResult,
  IndicatorSuite,
  KalmanState,
  MarkovRegime,
  OuResult,
  RiskMetrics,
} from "../core/types";
import {
  clamp,
  createSeededRng,
  finiteOr,
  hashStringToSeed,
  mean,
  quantile,
  sampleStandardizedStudentT,
  std,
} from "./math-utils";

const HORIZONS: { key: HorizonKey; label: string; seconds: number }[] = [
  { key: "5s", label: "Next 5s", seconds: 5 },
  { key: "15s", label: "Next 15s", seconds: 15 },
  { key: "60s", label: "Next 60s", seconds: 60 },
  { key: "5m", label: "Next 5m", seconds: 300 },
];

const CONE_OFFSETS = [0, 5, 10, 15, 30, 45, 60, 120, 180, 240, 300] as const;

export interface ForecastOutput {
  forecasts: Record<HorizonKey, HorizonForecast>;
  cone: ForecastConePoint[];
  compositeEdgeScore: number; // -100..+100
  compositeDriftPerSec: number;
}

/**
 * Multi-horizon stochastic forecaster combining:
 *  - Empirical-Bayes shrunk Kalman velocity drift
 *  - Ornstein-Uhlenbeck mean-reversion pull (weighted by Hurst H < 0.5)
 *  - 3-state Markov regime expected drift
 *  - Microstructure Order-Flow Imbalance (OFI) & MACD/RSI momentum factors
 * Simulated via 512 Antithetic-Variate Student-t (df=5) Monte Carlo paths
 * driven by a forward GARCH(1,1) conditional variance recursion.
 */
export function runStochasticForecast(params: {
  symbol: string;
  ts: number;
  price: number;
  dtSec: number;
  isCrypto?: boolean;
  kalman: KalmanState;
  garch: GarchResult;
  ou: OuResult;
  hurst: HurstResult;
  markov: MarkovRegime;
  indicators: IndicatorSuite;
}): ForecastOutput {
  const { symbol, ts, price, dtSec, isCrypto = false, kalman, garch, ou, hurst, markov, indicators } = params;
  const safePrice = Math.max(1e-6, price);
  const safeDt = clamp(dtSec, 0.25, 86_400);
  const sigmaSec = Math.max(1e-5, garch.sigmaPerSec);

  // Shrink Kalman drift using its t-stat (prevents chasing random noise!)
  const trendReliability = clamp(Math.abs(kalman.trendTStat) / 2.2, 0, 1);
  const trendBoost = hurst.hurst > 0.52 ? 1.18 : hurst.hurst < 0.45 ? 0.45 : 0.8;
  const kalmanDrift = kalman.driftPerSec * trendReliability * trendBoost;

  // Weight OU mean-reversion pull higher when Hurst indicates anti-persistence
  const mrWeight = hurst.hurst < 0.45 ? 0.95 : hurst.hurst < 0.52 ? 0.45 : 0.15;
  const ouDrift = ou.isStationary ? ou.pullPerSec * mrWeight : 0;

  // Markov regime expected drift weighted by certainty (1 - entropy)
  const markovWeight = clamp(1 - markov.entropy, 0.05, 1) * 0.55;
  const markovDrift = markov.expectedDriftPerSec * markovWeight;

  // Micro-alpha from Order-Flow Imbalance & short-term technical slope (bounded!)
  const ofiSignal = clamp(indicators.orderFlowImbalance, -1, 1);
  const rsiBias = clamp((indicators.rsi14 - 50) / 50, -1, 1);
  // Overbought/oversold fade when mean-reverting
  const rsiComponent = hurst.hurst < 0.47 ? -rsiBias * 0.4 : rsiBias * 0.25;
  const macdBias = clamp(indicators.macdHistSlope / Math.max(1e-6, safePrice * 0.0005), -1, 1);

  const microAlphaPerSec = (0.55 * ofiSignal + 0.25 * rsiComponent + 0.2 * macdBias) * sigmaSec * 0.04;

  // Combined instantaneous drift scaled to realistic short-horizon SNR
  // (capped at ±0.068 * sigma/sqrt(sec) so 60s P(up) stays calibrated ~30%–72%, never 95%!)
  const rawDrift = 0.35 * kalmanDrift + 0.45 * ouDrift + 0.35 * markovDrift + microAlphaPerSec;
  const maxDriftPerSec = sigmaSec * 0.068;
  const compositeDriftPerSec = clamp(rawDrift, -maxDriftPerSec, maxDriftPerSec);

  // Compute human-legible edge score (-100..+100) from aligned normalized factors
  const normKalman = clamp(kalman.trendTStat / 2.5, -1, 1);
  const normMarkov = clamp(markov.bullProb - markov.bearProb, -1, 1);
  const normOu = ou.isStationary ? clamp(-ou.deviationZScore / 2.2, -1, 1) : 0;
  const edgeRaw =
    0.28 * normKalman +
    0.26 * normMarkov +
    0.22 * ofiSignal +
    0.14 * (hurst.hurst < 0.48 ? normOu : clamp(macdBias, -1, 1)) +
    0.1 * rsiComponent;
  const compositeEdgeScore = clamp(Math.round(edgeRaw * 100), -100, 100);

  // Deterministic PRNG seeded by symbol + 2-second bucket -> rock-steady UI!
  const seed = hashStringToSeed(`${symbol}:${Math.floor(ts / 2000)}`);
  const rng = createSeededRng(seed);

  // Antithetic-variate Student-t Monte Carlo (256 pairs = 512 paths)
  const pairs = 256;
  const numPaths = pairs * 2;
  const stepSec = 5;
  const totalSteps = 60; // 60 * 5s = 300s (5m)

  // Forward GARCH variance curve (reverts gradually toward long-run variance)
  const stepSigma: number[] = [];
  const tickFactor = Math.max(1, stepSec / safeDt);
  const secondsPerYear = isCrypto ? 365 * 24 * 3600 : 252 * 6.5 * 3600;
  const varStepLongRun = ((garch.longRunVolPct / 100) ** 2 / secondsPerYear) * stepSec;
  let currVar = Math.max(1e-12, sigmaSec * sigmaSec * stepSec);
  const persistPerStep = Math.pow(clamp(garch.persistence, 0.5, 0.98), tickFactor);
  for (let s = 0; s < totalSteps; s++) {
    stepSigma.push(Math.sqrt(Math.max(1e-12, currVar)));
    currVar = varStepLongRun * (1 - persistPerStep) + currVar * persistPerStep;
  }

  // Allocate path snapshots at required cone offsets
  const offsetSteps = new Set<number>(CONE_OFFSETS.map((sec) => Math.round(sec / stepSec)));
  const buckets = new Map<number, number[]>();
  for (const stepIdx of offsetSteps) {
    buckets.set(stepIdx, new Array<number>(numPaths));
  }

  // Drift damping (~31s half-life): short-horizon micro-edge decays cleanly into uncertainty
  const driftDecayPerStep = Math.exp(-stepSec / 45);
  const baseLogP = Math.log(safePrice);

  for (let p = 0; p < pairs; p++) {
    let lpPos = baseLogP;
    let lpNeg = baseLogP;

    const arr0 = buckets.get(0);
    if (arr0) {
      arr0[p * 2] = safePrice;
      arr0[p * 2 + 1] = safePrice;
    }

    let stepDrift = compositeDriftPerSec * stepSec;
    for (let s = 1; s <= totalSteps; s++) {
      const sig = stepSigma[s - 1] ?? sigmaSec * Math.sqrt(stepSec);
      const z = sampleStandardizedStudentT(rng, 5);

      // Gentle OU restoring pull toward equilibrium for longer offsets
      const ouRestore =
        ou.isStationary && hurst.hurst < 0.52
          ? ou.theta * 0.25 * (Math.log(Math.max(1e-6, ou.equilibriumPrice)) - lpPos) * stepSec
          : 0;
      const ouRestoreNeg =
        ou.isStationary && hurst.hurst < 0.52
          ? ou.theta * 0.25 * (Math.log(Math.max(1e-6, ou.equilibriumPrice)) - lpNeg) * stepSec
          : 0;

      // Itô correction -0.5 * sig^2 so E[P_t] matches drift cleanly
      const ito = -0.5 * sig * sig;

      lpPos += stepDrift + clamp(ouRestore, -sig, sig) + ito + sig * z;
      lpNeg += stepDrift + clamp(ouRestoreNeg, -sig, sig) + ito - sig * z;

      stepDrift *= driftDecayPerStep;

      if (offsetSteps.has(s)) {
        const arr = buckets.get(s);
        if (arr) {
          arr[p * 2] = Math.exp(clamp(lpPos, baseLogP - 0.35, baseLogP + 0.35));
          arr[p * 2 + 1] = Math.exp(clamp(lpNeg, baseLogP - 0.35, baseLogP + 0.35));
        }
      }
    }
  }

  // Build smooth forecast cone points
  const cone: ForecastConePoint[] = CONE_OFFSETS.map((offsetSec) => {
    if (offsetSec === 0) {
      return {
        offsetSec: 0,
        p10: safePrice,
        p25: safePrice,
        p50: safePrice,
        p75: safePrice,
        p90: safePrice,
      };
    }
    const stepIdx = Math.round(offsetSec / stepSec);
    const values = [...(buckets.get(stepIdx) ?? [safePrice])].sort((a, b) => a - b);
    return {
      offsetSec,
      p10: finiteOr(quantile(values, 0.1), safePrice),
      p25: finiteOr(quantile(values, 0.25), safePrice),
      p50: finiteOr(quantile(values, 0.5), safePrice),
      p75: finiteOr(quantile(values, 0.75), safePrice),
      p90: finiteOr(quantile(values, 0.9), safePrice),
    };
  });

  // Compute horizon forecast summaries
  const forecasts = {} as Record<HorizonKey, HorizonForecast>;
  for (const h of HORIZONS) {
    const stepIdx = Math.round(h.seconds / stepSec);
    const rawValues = buckets.get(stepIdx) ?? [safePrice];
    const sorted = [...rawValues].sort((a, b) => a - b);
    const expectedPrice = finiteOr(mean(rawValues), safePrice);
    const expectedReturnPct = ((expectedPrice - safePrice) / safePrice) * 100;
    const expectedReturnBps = expectedReturnPct * 100;

    // Flat dead-zone band: ±0.12 * 1-horizon sigma (avoids false coin-flip directional labels)
    const deadZone = safePrice * Math.max(0.00008, sigmaSec * Math.sqrt(h.seconds) * 0.15);
    let up = 0;
    let down = 0;
    let flat = 0;
    for (const v of rawValues) {
      if (v > safePrice + deadZone) up++;
      else if (v < safePrice - deadZone) down++;
      else flat++;
    }
    const denom = Math.max(1, rawValues.length);
    const probUp = up / denom;
    const probDown = down / denom;
    const probFlat = flat / denom;

    forecasts[h.key] = {
      key: h.key,
      label: h.label,
      seconds: h.seconds,
      expectedPrice,
      expectedReturnPct: finiteOr(expectedReturnPct, 0),
      expectedReturnBps: finiteOr(expectedReturnBps, 0),
      p10: finiteOr(quantile(sorted, 0.1), safePrice),
      p25: finiteOr(quantile(sorted, 0.25), safePrice),
      p50: finiteOr(quantile(sorted, 0.5), safePrice),
      p75: finiteOr(quantile(sorted, 0.75), safePrice),
      p90: finiteOr(quantile(sorted, 0.9), safePrice),
      probUp: finiteOr(probUp, 0.34),
      probFlat: finiteOr(probFlat, 0.32),
      probDown: finiteOr(probDown, 0.34),
      signalEdgePct: finiteOr((probUp - probDown) * 100, 0),
    };
  }

  return {
    forecasts,
    cone,
    compositeEdgeScore,
    compositeDriftPerSec,
  };
}

/**
 * Computes institutional-grade risk & position sizing metrics:
 * Historical + Parametric VaR/CVaR (95%, 99%), Sharpe & Sortino proxies,
 * Max Drawdown, and strictly capped Quarter-Kelly fraction.
 */
export function computeRiskMetrics(params: {
  prices: readonly number[];
  returns: readonly number[];
  dtSec: number;
  garch: GarchResult;
  forecast60s: HorizonForecast;
  edgeScore: number;
}): RiskMetrics {
  const { prices, returns, dtSec, garch, forecast60s, edgeScore } = params;
  const safeDt = clamp(dtSec, 0.25, 86_400);

  // 1-minute volatility in bps
  const sigma1mBps = Math.max(2, garch.sigmaPerSec * Math.sqrt(60) * 10000);

  // Empirical tail quantiles scaled to 1m horizon
  const sortedRets = [...returns].sort((a, b) => a - b);
  const scaleTo1m = Math.sqrt(60 / safeDt);
  const empVar95 = sortedRets.length >= 25 ? -quantile(sortedRets, 0.05) * scaleTo1m * 10000 : 0;
  const empVar99 = sortedRets.length >= 40 ? -quantile(sortedRets, 0.01) * scaleTo1m * 10000 : 0;

  // Student-t / Cornish-Fisher adjusted parametric tails
  const paramVar95 = 1.645 * sigma1mBps;
  const paramVar99 = 2.48 * sigma1mBps; // thicker tail than Gaussian 2.326

  const var95Bps1m = Math.max(empVar95, paramVar95);
  const var99Bps1m = Math.max(empVar99, paramVar99, var95Bps1m * 1.25);

  // Expected Shortfall (CVaR) = mean loss beyond VaR
  const cut95 = Math.max(1, Math.floor(sortedRets.length * 0.05));
  const tail95 = sortedRets.slice(0, cut95);
  const empCvar95 = tail95.length > 0 ? -mean(tail95) * scaleTo1m * 10000 : 0;
  const cvar95Bps1m = Math.max(empCvar95, 2.063 * sigma1mBps, var95Bps1m * 1.15);
  const cvar99Bps1m = Math.max(cvar95Bps1m * 1.28, 2.95 * sigma1mBps, var99Bps1m * 1.15);

  // Rolling Sharpe & Sortino proxies over current window
  const rMean = mean(returns);
  const rStd = Math.max(1e-7, std(returns, 1));
  const downside = returns.filter((r) => r < 0);
  const dStd = Math.max(1e-7, downside.length > 2 ? std(downside, 0) : rStd);
  const annScale = Math.sqrt(Math.max(1, 3600 * 6.5 / safeDt));
  const sharpeProxy = clamp((rMean / rStd) * annScale * 0.2, -5, 5);
  const sortinoProxy = clamp((rMean / dStd) * annScale * 0.2, -6, 6);

  // Max Drawdown over visible window
  let peak = prices[0] ?? 1;
  let maxDd = 0;
  for (const p of prices) {
    if (p > peak) peak = p;
    if (peak > 0) {
      const dd = (peak - p) / peak;
      if (dd > maxDd) maxDd = dd;
    }
  }

  // Kelly Criterion: f* = (p * b - q) / b where b = reward / risk
  const isBull = edgeScore >= 0;
  const pWin = clamp(isBull ? forecast60s.probUp + 0.5 * forecast60s.probFlat : forecast60s.probDown + 0.5 * forecast60s.probFlat, 0.35, 0.72);
  const qLose = 1 - pWin;
  const suggestedStopBps = clamp(Math.round(sigma1mBps * 1.45), 10, 400);
  const rewardMult = clamp(1.35 + Math.abs(edgeScore) / 110, 1.2, 2.4);
  const suggestedTargetBps = Math.round(suggestedStopBps * rewardMult);
  const riskRewardRatio = suggestedTargetBps / suggestedStopBps;

  const fullKelly = clamp((pWin * riskRewardRatio - qLose) / riskRewardRatio, 0, 0.6);
  // Strictly cap Quarter-Kelly at 15% for responsible sizing guidance
  const quarterKelly = clamp(fullKelly * 0.25, 0, 0.15);

  return {
    var95Bps1m: finiteOr(var95Bps1m, 12),
    var99Bps1m: finiteOr(var99Bps1m, 18),
    cvar95Bps1m: finiteOr(cvar95Bps1m, 15),
    cvar99Bps1m: finiteOr(cvar99Bps1m, 22),
    sharpeProxy: finiteOr(sharpeProxy, 0),
    sortinoProxy: finiteOr(sortinoProxy, 0),
    maxDrawdownPct: finiteOr(maxDd * 100, 0),
    fullKellyFraction: finiteOr(fullKelly, 0),
    quarterKellyFraction: finiteOr(quarterKelly, 0),
    suggestedStopBps,
    suggestedTargetBps,
    riskRewardRatio: finiteOr(riskRewardRatio, 1.5),
  };
}
