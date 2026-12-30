import type { KalmanState, MarketTick } from "../core/types";
import { clamp, finiteOr, logReturns, madStd, mean } from "./math-utils";

/**
 * Constant-Velocity Local Linear Trend Kalman Filter in log-price space.
 *
 * State vector: x_t = [ln(P_t), drift_t]^T
 * Dynamics:
 *   ln(P_{t+1}) = ln(P_t) + drift_t * dt + w_p
 *   drift_{t+1} = phi * drift_t + w_v     (phi = 0.96 gently damps runaway drift)
 * Observation:
 *   y_t = [1, 0] * x_t + eps_t,  Var(eps_t) = R (adaptive via robust MAD)
 *
 * Uses the symmetric positive-definite Joseph covariance update:
 *   P = (I - K H) P^- (I - K H)^T + K R K^T
 * for aerospace-grade numerical stability.
 */
export function runKalmanFilter(
  ticks: readonly MarketTick[],
  dtSec: number
): KalmanState {
  const n = ticks.length;
  const safeDt = clamp(dtSec, 0.25, 86_400);

  if (n === 0) {
    return {
      denoisedPrice: 0,
      denoisedSeries: [],
      driftPerSec: 0,
      driftBpsPerMin: 0,
      accelerationPerSec2: 0,
      innovationZScore: 0,
      kalmanGain: 0,
      logPriceStd: 0,
      trendTStat: 0,
    };
  }

  const prices = ticks.map((t) => Math.max(1e-9, t.price));
  const logPrices = prices.map((p) => Math.log(p));
  const rets = logReturns(prices);

  // Robust measurement variance R estimated from MAD of recent log-returns
  const retScale = Math.max(1e-5, madStd(rets.slice(-Math.min(rets.length, 60))));
  const R = retScale * retScale * 1.65;

  // Process noise Q: tune signal-to-noise ratio for crisp yet smooth denoising
  const qPrice = retScale * retScale * 0.28;
  const qDrift = (retScale / safeDt) * (retScale / safeDt) * 0.012;
  const phi = 0.96;

  // Initial state x = [logP_0, 0]
  let x0 = logPrices[0] ?? 0;
  let x1 = 0;

  // Initial covariance P (2x2 symmetric)
  let p00 = R * 2;
  let p01 = 0;
  let p11 = qDrift * 25;

  const denoisedSeries: number[] = [];
  const driftHistory: number[] = [];
  let lastInnovZ = 0;
  let lastGain0 = 0.5;

  for (let i = 0; i < n; i++) {
    const z = logPrices[i] ?? x0;

    // 1. Predict step (skip on i=0 so initial state anchors on tick 0)
    if (i > 0) {
      const px0 = x0 + x1 * safeDt;
      const px1 = phi * x1;

      // P^- = F P F^T + Q where F = [[1, dt], [0, phi]]
      const fp00 = p00 + safeDt * p01;
      const fp01 = p01 + safeDt * p11;
      const fp10 = phi * p01;
      const fp11 = phi * p11;

      const pp00 = fp00 + safeDt * fp01 + qPrice;
      const pp01 = fp01 * phi;
      const pp11 = fp11 * phi + qDrift;
      void fp10;

      x0 = px0;
      x1 = px1;
      p00 = pp00;
      p01 = pp01;
      p11 = pp11;
    }

    // 2. Update step: H = [1, 0]
    const innov = z - x0;
    const S = Math.max(1e-12, p00 + R);
    const k0 = p00 / S;
    const k1 = p01 / S;

    x0 = x0 + k0 * innov;
    x1 = x1 + k1 * innov;

    // Clamp drift to plausible extreme (±25 bps/sec) to prevent numerical spikes
    x1 = clamp(x1, -0.0025, 0.0025);

    // Joseph form update for (I - KH) P^- (I - KH)^T + K R K^T
    const a00 = 1 - k0;
    const a10 = -k1;

    // M = A * P^-
    const m00 = a00 * p00;
    const m01 = a00 * p01;
    const m10 = a10 * p00 + p01;
    const m11 = a10 * p01 + p11;

    // P = M * A^T + K R K^T
    const np00 = m00 * a00 + k0 * R * k0;
    const np01 = m00 * a10 + m01 + k0 * R * k1;
    const np11 = m10 * a10 + m11 + k1 * R * k1;

    p00 = Math.max(1e-12, np00);
    p01 = np01;
    p11 = Math.max(1e-14, np11);

    denoisedSeries.push(Math.exp(x0));
    driftHistory.push(x1);
    lastInnovZ = clamp(innov / Math.sqrt(S), -6, 6);
    lastGain0 = clamp(k0, 0, 1);
  }

  // Smooth acceleration estimate from recent drift window
  let acceleration = 0;
  if (driftHistory.length >= 12) {
    const recent = driftHistory.slice(-6);
    const prior = driftHistory.slice(-12, -6);
    acceleration = (mean(recent) - mean(prior)) / (6 * safeDt);
  }

  const driftStd = Math.sqrt(Math.max(1e-14, p11));
  const trendTStat = clamp(x1 / driftStd, -6, 6);
  const denoisedPrice = finiteOr(Math.exp(x0), prices[n - 1] ?? 0);

  return {
    denoisedPrice,
    denoisedSeries,
    driftPerSec: finiteOr(x1, 0),
    driftBpsPerMin: finiteOr(x1 * 60 * 10000, 0),
    accelerationPerSec2: finiteOr(acceleration, 0),
    innovationZScore: finiteOr(lastInnovZ, 0),
    kalmanGain: finiteOr(lastGain0, 0.5),
    logPriceStd: finiteOr(Math.sqrt(p00), retScale),
    trendTStat: finiteOr(trendTStat, 0),
  };
}
