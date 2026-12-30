import type { HurstResult, MarkovRegime, OuResult } from "../core/types";
import { clamp, finiteOr, logSumExp, mean, std, variance } from "./math-utils";

/**
 * Fits a discrete-time Ornstein-Uhlenbeck process to log-prices:
 *   dx_t = theta * (mu - x_t) dt + sigma dW_t
 * Exact discretization yields an AR(1):
 *   x_{t+1} = a + b * x_t + eta_t,  where b = exp(-theta * dt), mu = a / (1 - b)
 */
export function fitOrnsteinUhlenbeck(
  prices: readonly number[],
  dtSec: number
): OuResult {
  const safeDt = clamp(dtSec, 0.25, 86_400);
  const lastPrice = prices[prices.length - 1] ?? 1;
  if (prices.length < 24) {
    return {
      theta: 0,
      equilibriumPrice: lastPrice,
      halfLifeSec: null,
      deviationZScore: 0,
      pullPerSec: 0,
      isStationary: false,
    };
  }

  // Use recent window so equilibrium adapts to intraday regimes
  const window = prices.slice(-Math.min(prices.length, 140));
  const xs = window.map((p) => Math.log(Math.max(1e-9, p)));
  const n = xs.length - 1;

  let sumX = 0;
  let sumY = 0;
  let sumXX = 0;
  let sumXY = 0;
  for (let i = 0; i < n; i++) {
    const x = xs[i] ?? 0;
    const y = xs[i + 1] ?? 0;
    sumX += x;
    sumY += y;
    sumXX += x * x;
    sumXY += x * y;
  }

  const denom = n * sumXX - sumX * sumX;
  if (Math.abs(denom) < 1e-14) {
    return {
      theta: 0,
      equilibriumPrice: lastPrice,
      halfLifeSec: null,
      deviationZScore: 0,
      pullPerSec: 0,
      isStationary: false,
    };
  }

  const b = (n * sumXY - sumX * sumY) / denom;
  const a = (sumY - b * sumX) / n;
  const currentX = xs[xs.length - 1] ?? 0;
  const rollingMeanX = mean(xs);
  const rollingStdX = Math.max(1e-6, std(xs, 1));

  // Stationary mean-reverting only when 0.02 < b < 0.992
  const isStationary = b > 0.02 && b < 0.992;
  if (!isStationary) {
    const devZ = clamp((currentX - rollingMeanX) / rollingStdX, -5, 5);
    return {
      theta: 0,
      equilibriumPrice: finiteOr(Math.exp(rollingMeanX), lastPrice),
      halfLifeSec: null,
      deviationZScore: finiteOr(devZ, 0),
      pullPerSec: 0,
      isStationary: false,
    };
  }

  const theta = clamp(-Math.log(b) / safeDt, 0.0005, 0.5);
  const rawMu = a / (1 - b);
  // Anchor equilibrium softly to rolling mean to avoid wild extrapolation when b ≈ 0.99
  const muBlend = b > 0.96 ? 0.45 * rawMu + 0.55 * rollingMeanX : 0.75 * rawMu + 0.25 * rollingMeanX;
  const equilibriumPrice = Math.exp(muBlend);
  const halfLifeSec = Math.LN2 / theta;

  // Residual std for stationary OU standard deviation: sigma_ou = sigma_eps / sqrt(1 - b^2)
  let residSq = 0;
  for (let i = 0; i < n; i++) {
    const resid = (xs[i + 1] ?? 0) - (a + b * (xs[i] ?? 0));
    residSq += resid * resid;
  }
  const sigmaEps = Math.sqrt(Math.max(1e-12, residSq / Math.max(1, n - 2)));
  const stationaryStd = Math.max(rollingStdX * 0.35, sigmaEps / Math.sqrt(Math.max(1e-4, 1 - b * b)));

  const deviationZScore = clamp((currentX - muBlend) / stationaryStd, -5, 5);
  // Expected instantaneous OU log-return pull per second
  const pullPerSec = clamp(theta * (muBlend - currentX), -0.0015, 0.0015);

  return {
    theta: finiteOr(theta, 0),
    equilibriumPrice: finiteOr(equilibriumPrice, lastPrice),
    halfLifeSec: finiteOr(halfLifeSec, 60),
    deviationZScore: finiteOr(deviationZScore, 0),
    pullPerSec: finiteOr(pullPerSec, 0),
    isStationary: true,
  };
}

/**
 * Computes the Hurst exponent using a blend of:
 * 1) Multi-scale Rescaled Range (R/S) OLS slope
 * 2) Lo-MacKinlay Variance Ratio estimator VR(q) = Var(r^(q)) / (q * Var(r))
 *    (Since E[VR(q)] ≈ q^(2H - 1), H ≈ 0.5 + 0.5 * log(VR(q)) / log(q))
 */
export function estimateHurst(returns: readonly number[]): HurstResult {
  const n = returns.length;
  if (n < 32) {
    return {
      hurst: 0.5,
      rsHurst: 0.5,
      varianceRatioQ4: 1,
      varianceRatioQ8: 1,
      interpretation: "RANDOM_WALK",
    };
  }

  // 1. Multi-scale R/S analysis
  const windowSizes = [8, 12, 16, 24, 32, 48, 64].filter((w) => w <= Math.floor(n / 2));
  const logW: number[] = [];
  const logRS: number[] = [];

  for (const w of windowSizes) {
    const blocks = Math.floor(n / w);
    if (blocks < 2) continue;
    let rsSum = 0;
    let validBlocks = 0;

    for (let b = 0; b < blocks; b++) {
      const slice = returns.slice(b * w, (b + 1) * w);
      const m = mean(slice);
      const s = std(slice, 0);
      if (s < 1e-10) continue;

      let cum = 0;
      let minCum = 0;
      let maxCum = 0;
      for (let i = 0; i < slice.length; i++) {
        cum += (slice[i] ?? 0) - m;
        if (cum < minCum) minCum = cum;
        if (cum > maxCum) maxCum = cum;
      }
      const range = maxCum - minCum;
      if (range > 0) {
        rsSum += range / s;
        validBlocks++;
      }
    }

    if (validBlocks > 0) {
      logW.push(Math.log(w));
      logRS.push(Math.log(rsSum / validBlocks));
    }
  }

  let rsHurst = 0.5;
  if (logW.length >= 2) {
    const mx = mean(logW);
    const my = mean(logRS);
    let num = 0;
    let den = 0;
    for (let i = 0; i < logW.length; i++) {
      const dx = (logW[i] ?? 0) - mx;
      num += dx * ((logRS[i] ?? 0) - my);
      den += dx * dx;
    }
    if (den > 1e-12) {
      rsHurst = clamp(num / den, 0.08, 0.92);
    }
  }

  // 2. Lo-MacKinlay Variance Ratio VR(q) for q = 4 and q = 8
  const baseVar = variance(returns, 1);
  const calcVr = (q: number): number => {
    if (baseVar < 1e-13 || n <= q * 2) return 1;
    const agg: number[] = [];
    for (let i = 0; i <= n - q; i++) {
      let s = 0;
      for (let j = 0; j < q; j++) {
        s += returns[i + j] ?? 0;
      }
      agg.push(s);
    }
    const vr = variance(agg, 1) / (q * baseVar);
    return clamp(vr, 0.25, 3.0);
  };

  const vr4 = calcVr(4);
  const vr8 = calcVr(8);
  const hVr4 = clamp(0.5 + 0.5 * (Math.log(vr4) / Math.log(4)), 0.08, 0.92);
  const hVr8 = clamp(0.5 + 0.5 * (Math.log(vr8) / Math.log(8)), 0.08, 0.92);
  const vrHurst = 0.55 * hVr4 + 0.45 * hVr8;

  // Blend R/S and Variance Ratio (VR is unbiased on finite samples; R/S captures amplitude memory)
  const hurst = clamp(0.45 * rsHurst + 0.55 * vrHurst, 0.08, 0.92);

  let interpretation: HurstResult["interpretation"] = "RANDOM_WALK";
  if (hurst < 0.45) interpretation = "MEAN_REVERTING";
  else if (hurst > 0.55) interpretation = "TRENDING";

  return {
    hurst: finiteOr(hurst, 0.5),
    rsHurst: finiteOr(rsHurst, 0.5),
    varianceRatioQ4: finiteOr(vr4, 1),
    varianceRatioQ8: finiteOr(vr8, 1),
    interpretation,
  };
}

/**
 * 3-State Bayesian Hidden Markov Regime Filter (Bull / Range / Bear).
 * Runs forward filtering in log-space (logSumExp normalization) to prevent
 * underflow over long return streams.
 */
export function runMarkovRegimeFilter(
  returns: readonly number[],
  sigmaPerTick: number,
  dtSec: number
): MarkovRegime {
  const safeDt = clamp(dtSec, 0.25, 86_400);
  const safeSigma = Math.max(1e-5, sigmaPerTick);

  // Regime emission means scaled to current volatility (~0.28 sigma drift)
  const muBull = 0.28 * safeSigma;
  const muRange = 0;
  const muBear = -0.28 * safeSigma;
  const mus = [muBull, muRange, muBear] as const;

  // Slight variance inflation for range vs trending states
  const stds = [safeSigma * 0.95, safeSigma * 0.85, safeSigma * 0.95] as const;

  // Sticky transition matrix rows = previous state, cols = next state [Bull, Range, Bear]
  const trans = [
    [0.91, 0.075, 0.015],
    [0.045, 0.91, 0.045],
    [0.015, 0.075, 0.91],
  ] as const;

  // Uniform initial log-prior
  let logPost = [Math.log(1 / 3), Math.log(1 / 3), Math.log(1 / 3)];

  const window = returns.slice(-Math.min(returns.length, 120));
  for (let i = 0; i < window.length; i++) {
    const r = window[i] ?? 0;
    const nextLogPost: number[] = [0, 0, 0];

    for (let s = 0; s < 3; s++) {
      // Predicted log probability from previous posterior through transition matrix
      const predTerms: number[] = [];
      for (let prev = 0; prev < 3; prev++) {
        predTerms.push((logPost[prev] ?? -10) + Math.log(trans[prev]?.[s] ?? 0.01));
      }
      const logPred = logSumExp(predTerms);

      // Gaussian log emission likelihood
      const muS = mus[s] ?? 0;
      const sdS = stds[s] ?? safeSigma;
      const z = (r - muS) / sdS;
      const logLik = -0.5 * (Math.log(2 * Math.PI) + 2 * Math.log(sdS) + z * z);

      nextLogPost[s] = logPred + logLik;
    }

    const norm = logSumExp(nextLogPost);
    logPost = nextLogPost.map((v) => v - norm);
  }

  const bullProb = clamp(Math.exp(logPost[0] ?? -2), 0, 1);
  const rangeProb = clamp(Math.exp(logPost[1] ?? -2), 0, 1);
  const bearProb = clamp(Math.exp(logPost[2] ?? -2), 0, 1);
  const total = Math.max(1e-9, bullProb + rangeProb + bearProb);

  const pb = bullProb / total;
  const pr = rangeProb / total;
  const pd = bearProb / total;

  let dominant: MarkovRegime["dominant"] = "RANGE";
  if (pb >= pr && pb >= pd) dominant = "BULL";
  else if (pd >= pr && pd >= pb) dominant = "BEAR";

  const expectedDriftPerTick = pb * muBull + pr * muRange + pd * muBear;
  const expectedDriftPerSec = expectedDriftPerTick / safeDt;

  // Normalized Shannon entropy in [0, 1]
  const h = -[pb, pr, pd].reduce(
    (acc, p) => (p > 1e-12 ? acc + p * Math.log(p) : acc),
    0
  );
  const entropy = clamp(h / Math.log(3), 0, 1);

  return {
    bullProb: finiteOr(pb, 1 / 3),
    rangeProb: finiteOr(pr, 1 / 3),
    bearProb: finiteOr(pd, 1 / 3),
    dominant,
    expectedDriftPerSec: finiteOr(expectedDriftPerSec, 0),
    entropy: finiteOr(entropy, 1),
  };
}
