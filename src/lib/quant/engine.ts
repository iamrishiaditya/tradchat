import type {
  CalibrationStats,
  DataSourceMode,
  InstrumentSpec,
  MarketTick,
  QuantSnapshot,
} from "../core/types";
import { buildPlainEnglishInsight, classifyRegime } from "./analyst";
import { CalibrationTracker } from "./calibration";
import { computeRiskMetrics, runStochasticForecast } from "./forecast";
import { fitGarch11 } from "./garch";
import { runKalmanFilter } from "./kalman";
import { clamp, finiteOr, logReturns } from "./math-utils";
import { estimateHurst, fitOrnsteinUhlenbeck, runMarkovRegimeFilter } from "./regime";
import { computeIndicatorSuite, runFftCycleAnalysis } from "./signals";

/**
 * Estimates median tick interval in seconds from recent timestamps.
 */
function estimateDtSec(ticks: readonly MarketTick[]): number {
  if (ticks.length < 3) return 2;
  const diffs: number[] = [];
  const start = Math.max(1, ticks.length - 30);
  for (let i = start; i < ticks.length; i++) {
    const dt = ((ticks[i]?.ts ?? 0) - (ticks[i - 1]?.ts ?? 0)) / 1000;
    if (dt > 0.1 && dt < 400_000) diffs.push(dt);
  }
  if (diffs.length === 0) return 2;
  diffs.sort((a, b) => a - b);
  return clamp(diffs[Math.floor(diffs.length / 2)] ?? 2, 0.5, 86_400);
}

/**
 * Runs the entire TradePulse quant pipeline for a single instrument snapshot:
 *  Kalman Filter -> GARCH(1,1) -> OU MLE -> Hurst/VR -> Markov 3-state HMM
 *  -> Radix-2 FFT -> Microstructure Indicators -> Antithetic Student-t MC Cone
 *  -> VaR/CVaR/Quarter-Kelly -> Calibration Grading -> Plain-English Verdict.
 */
export function computeQuantSnapshot(params: {
  spec: InstrumentSpec;
  ticks: readonly MarketTick[];
  source: DataSourceMode;
  sessionOpen: number;
  tracker?: CalibrationTracker;
  staticCalibration?: CalibrationStats;
}): QuantSnapshot {
  const t0 = performance.now();
  const { spec, ticks, source, sessionOpen, tracker, staticCalibration } = params;

  const latest = ticks[ticks.length - 1];
  const prev = ticks[Math.max(0, ticks.length - 2)];
  const ts = latest?.ts ?? Date.now();
  const price = latest?.price ?? spec.basePrice;
  const prevPrice = prev?.price ?? price;
  const dtSec = estimateDtSec(ticks);

  const prices = ticks.map((t) => t.price);
  const rets = logReturns(prices);

  let high = price;
  let low = price;
  for (const p of prices) {
    if (p > high) high = p;
    if (p < low) low = p;
  }

  const spreadBps =
    latest && price > 0 ? Math.max(0.5, ((latest.ask - latest.bid) / price) * 10000) : 2;

  // 1. State-space denoising
  const kalman = runKalmanFilter(ticks, dtSec);

  // 2. Conditional volatility & jump detection
  const garch = fitGarch11(rets, dtSec, spec.annualVol, spec.region === "CRYPTO");

  // 3. Mean reversion (OU) & fractal persistence (Hurst + VR)
  const ou = fitOrnsteinUhlenbeck(prices, dtSec);
  const hurst = estimateHurst(rets);

  // 4. Bayesian Hidden Markov Regime
  const markov = runMarkovRegimeFilter(rets, garch.sigmaPerTick, dtSec);

  // 5. Spectral cycle detector (FFT) & microstructure indicators
  const fft = runFftCycleAnalysis(rets, dtSec);
  const indicators = computeIndicatorSuite(ticks);

  // 6. Stochastic multi-horizon Monte Carlo forecast + cone
  const { forecasts, cone, compositeEdgeScore } = runStochasticForecast({
    symbol: spec.symbol,
    ts,
    price,
    dtSec,
    isCrypto: spec.region === "CRYPTO",
    kalman,
    garch,
    ou,
    hurst,
    markov,
    indicators,
  });

  // 7. Risk metrics (VaR, CVaR, Sharpe, Sortino, Drawdown, Quarter-Kelly)
  const risk = computeRiskMetrics({
    prices,
    returns: rets,
    dtSec,
    garch,
    forecast60s: forecasts["60s"],
    edgeScore: compositeEdgeScore,
  });

  // 8. Honest self-calibration ledger
  const calibration: CalibrationStats = tracker
    ? tracker.recordAndGrade(spec.symbol, ts, price, forecasts)
    : staticCalibration ?? {
        overallHitRatePct: 50,
        overallBrierScore: 0.25,
        totalGraded: 0,
        horizons: {
          "5s": { key: "5s", sampleCount: 0, hitRatePct: 50, brierScore: 0.25, maeBps: 0, coneCoveragePct: 80 },
          "15s": { key: "15s", sampleCount: 0, hitRatePct: 50, brierScore: 0.25, maeBps: 0, coneCoveragePct: 80 },
          "60s": { key: "60s", sampleCount: 0, hitRatePct: 50, brierScore: 0.25, maeBps: 0, coneCoveragePct: 80 },
          "5m": { key: "5m", sampleCount: 0, hitRatePct: 50, brierScore: 0.25, maeBps: 0, coneCoveragePct: 80 },
        },
        reliabilityNote: "Warming up — collecting live forecast outcomes.",
      };

  // 9. Plain-English synthesis for the consumer UI & group chat
  const insight = buildPlainEnglishInsight({
    spec,
    price,
    kalman,
    garch,
    ou,
    hurst,
    markov,
    indicators,
    forecasts,
    calibration,
    edgeScore: compositeEdgeScore,
  });

  const regimeLabel = classifyRegime(hurst, markov, ou);
  const safeOpen = sessionOpen > 0 ? sessionOpen : spec.basePrice;
  const change = price - safeOpen;
  const changePct = safeOpen > 0 ? (change / safeOpen) * 100 : 0;

  return {
    symbol: spec.symbol,
    ts,
    source,
    price,
    prevPrice,
    sessionOpen: safeOpen,
    change: finiteOr(change, 0),
    changePct: finiteOr(changePct, 0),
    high,
    low,
    spreadBps: finiteOr(spreadBps, 2),
    tickIntervalSec: dtSec,
    ticks: ticks.slice(-110),
    kalman,
    garch,
    ou,
    hurst,
    markov,
    fft,
    indicators,
    risk,
    forecasts,
    cone,
    calibration,
    insight,
    regimeLabel,
    computeMs: finiteOr(performance.now() - t0, 0.5),
  };
}
