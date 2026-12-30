import type { GarchResult, VolatilityRegime } from "../core/types";
import { clamp, finiteOr, mean, variance } from "./math-utils";

const SECONDS_PER_TRADING_YEAR = 252 * 6.5 * 3600; // ~5.897e6 sec for equities

function gaussianLogLik(
  returns: readonly number[],
  omega: number,
  alpha: number,
  beta: number,
  initVar: number
): { ll: number; lastVar: number } {
  let sigma2 = Math.max(1e-12, initVar);
  let ll = 0;
  for (let i = 0; i < returns.length; i++) {
    const r = returns[i] ?? 0;
    const clampedVar = Math.max(1e-12, sigma2);
    ll += -0.5 * (Math.log(2 * Math.PI) + Math.log(clampedVar) + (r * r) / clampedVar);
    sigma2 = omega + alpha * (r * r) + beta * clampedVar;
  }
  return { ll, lastVar: Math.max(1e-12, sigma2) };
}

/**
 * Fits a stationary GARCH(1,1) conditional volatility model using
 * variance targeting (omega = var_uncond * (1 - alpha - beta)) and
 * constrained maximum-likelihood search over alpha and beta.
 *
 * Also computes EWMA (lambda=0.94), Bipower Variation jump ratio,
 * annualized vol %, and classifies the current volatility regime.
 */
export function fitGarch11(
  returns: readonly number[],
  dtSec: number,
  priorAnnualVol = 0.28,
  isCrypto = false
): GarchResult {
  const safeDt = clamp(dtSec, 0.25, 86_400);
  const secondsPerYear = isCrypto ? 365 * 24 * 3600 : SECONDS_PER_TRADING_YEAR;
  const ticksPerYear = secondsPerYear / safeDt;

  const fallbackTickSigma = priorAnnualVol / Math.sqrt(ticksPerYear);
  const fallbackResult: GarchResult = {
    omega: fallbackTickSigma * fallbackTickSigma * 0.08,
    alpha: 0.08,
    beta: 0.84,
    persistence: 0.92,
    sigmaPerTick: fallbackTickSigma,
    sigmaPerSec: fallbackTickSigma / Math.sqrt(safeDt),
    annualizedVolPct: priorAnnualVol * 100,
    ewmaAnnualizedVolPct: priorAnnualVol * 100,
    realizedVolBps1m: (fallbackTickSigma / Math.sqrt(safeDt)) * Math.sqrt(60) * 10000,
    jumpRatio: 1,
    regime: "NORMAL",
    longRunVolPct: priorAnnualVol * 100,
    logLikelihood: 0,
  };

  if (returns.length < 20) return fallbackResult;

  // Demean returns for innovation residuals eps_t = r_t - mu
  const mu = mean(returns);
  const eps = returns.map((r) => r - mu);
  const rawVar = Math.max(1e-11, variance(eps, 1));

  // Coarse grid MLE with variance targeting (guaranteed stationarity alpha+beta <= 0.98)
  let bestAlpha = 0.08;
  let bestBeta = 0.84;
  let bestLL = -Infinity;
  let bestLastVar = rawVar;

  const alphaGrid = [0.03, 0.06, 0.09, 0.13, 0.18, 0.24];
  const persistGrid = [0.78, 0.85, 0.9, 0.94, 0.97];

  for (const alpha of alphaGrid) {
    for (const p of persistGrid) {
      const beta = p - alpha;
      if (beta < 0.05) continue;
      const omega = Math.max(1e-13, rawVar * (1 - alpha - beta));
      const { ll, lastVar } = gaussianLogLik(eps, omega, alpha, beta, rawVar);
      if (ll > bestLL) {
        bestLL = ll;
        bestAlpha = alpha;
        bestBeta = beta;
        bestLastVar = lastVar;
      }
    }
  }

  // Local refinement pass (coordinate pattern search)
  let step = 0.02;
  for (let round = 0; round < 3; round++) {
    for (const da of [-step, 0, step]) {
      for (const db of [-step, 0, step]) {
        const na = clamp(bestAlpha + da, 0.01, 0.35);
        const nb = clamp(bestBeta + db, 0.05, 0.96);
        if (na + nb > 0.985) continue;
        const omega = Math.max(1e-13, rawVar * (1 - na - nb));
        const { ll, lastVar } = gaussianLogLik(eps, omega, na, nb, rawVar);
        if (ll > bestLL) {
          bestLL = ll;
          bestAlpha = na;
          bestBeta = nb;
          bestLastVar = lastVar;
        }
      }
    }
    step *= 0.5;
  }

  const bestOmega = Math.max(1e-13, rawVar * (1 - bestAlpha - bestBeta));
  const persistence = bestAlpha + bestBeta;

  // RiskMetrics EWMA (lambda = 0.94)
  const lambda = 0.94;
  let ewmaVar = rawVar;
  for (let i = 0; i < eps.length; i++) {
    const e = eps[i] ?? 0;
    ewmaVar = lambda * ewmaVar + (1 - lambda) * e * e;
  }

  // Bipower Variation (Barndorff-Nielsen & Shephard) jump ratio proxy
  // BV = (pi/2) * sum |r_t| |r_{t-1}|
  let rv = 0;
  let bv = 0;
  const recentEps = eps.slice(-Math.min(eps.length, 60));
  for (let i = 0; i < recentEps.length; i++) {
    const e = recentEps[i] ?? 0;
    rv += e * e;
    if (i > 0) {
      bv += Math.abs(e) * Math.abs(recentEps[i - 1] ?? 0);
    }
  }
  bv *= (Math.PI / 2) * (recentEps.length / Math.max(1, recentEps.length - 1));
  const jumpRatio = bv > 1e-12 ? clamp(rv / bv, 0.5, 4) : 1;

  const sigmaPerTick = Math.sqrt(Math.max(1e-12, bestLastVar));
  const sigmaPerSec = sigmaPerTick / Math.sqrt(safeDt);
  const annualizedVolPct = clamp(sigmaPerTick * Math.sqrt(ticksPerYear) * 100, 1, 350);
  const ewmaAnnualizedVolPct = clamp(
    Math.sqrt(Math.max(1e-12, ewmaVar)) * Math.sqrt(ticksPerYear) * 100,
    1,
    350
  );
  const longRunVolPct = clamp(Math.sqrt(rawVar) * Math.sqrt(ticksPerYear) * 100, 1, 350);

  // Regime compares current conditional vol against stock's own long-run vol
  const volRatio = annualizedVolPct / Math.max(1, longRunVolPct);
  let regime: VolatilityRegime = "NORMAL";
  if (volRatio < 0.78 && jumpRatio < 1.3) regime = "CALM";
  else if (volRatio > 1.55 || jumpRatio > 1.75) regime = "STORM";
  else if (volRatio > 1.18 || jumpRatio > 1.35) regime = "ELEVATED";

  return {
    omega: bestOmega,
    alpha: bestAlpha,
    beta: bestBeta,
    persistence,
    sigmaPerTick: finiteOr(sigmaPerTick, fallbackTickSigma),
    sigmaPerSec: finiteOr(sigmaPerSec, fallbackTickSigma / Math.sqrt(safeDt)),
    annualizedVolPct: finiteOr(annualizedVolPct, priorAnnualVol * 100),
    ewmaAnnualizedVolPct: finiteOr(ewmaAnnualizedVolPct, priorAnnualVol * 100),
    realizedVolBps1m: finiteOr(sigmaPerSec * Math.sqrt(60) * 10000, 10),
    jumpRatio: finiteOr(jumpRatio, 1),
    regime,
    longRunVolPct: finiteOr(longRunVolPct, priorAnnualVol * 100),
    logLikelihood: finiteOr(bestLL, 0),
  };
}
