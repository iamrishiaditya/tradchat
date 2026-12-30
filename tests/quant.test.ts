import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { runKalmanFilter } from "../src/lib/quant/kalman";
import { fitGarch11 } from "../src/lib/quant/garch";
import { estimateHurst, fitOrnsteinUhlenbeck, runMarkovRegimeFilter } from "../src/lib/quant/regime";
import { computeIndicatorSuite, runFftCycleAnalysis } from "../src/lib/quant/signals";
import { computeQuantSnapshot } from "../src/lib/quant/engine";
import { CalibrationTracker } from "../src/lib/quant/calibration";
import { computeWalkForwardMarkers } from "../src/lib/quant/backtest-markers";
import { scoreHeadlineSentiment } from "../src/lib/research/deep-signals";
import { createSeededRng, logReturns, normalCdf, sampleNormal } from "../src/lib/quant/math-utils";
import { getInstrument } from "../src/lib/market/instruments";
import type { MarketTick } from "../src/lib/core/types";

function makeSyntheticTicks(
  prices: number[],
  dtSec = 2,
  sidePattern: (i: number) => 1 | -1 = (i) => (i % 2 === 0 ? 1 : -1)
): MarketTick[] {
  const start = 1700000000000;
  return prices.map((price, i) => ({
    ts: start + i * dtSec * 1000,
    price,
    volume: 1000 + (i % 5) * 200,
    side: sidePattern(i),
    bid: price * 0.9998,
    ask: price * 1.0002,
  }));
}

describe("TradePulse Quant Engine — Mathematical Verification", () => {
  it("normalCdf matches known standard normal quantiles accurately", () => {
    assert.ok(Math.abs(normalCdf(0) - 0.5) < 1e-6);
    assert.ok(Math.abs(normalCdf(1.96) - 0.9750021) < 1e-4);
    assert.ok(Math.abs(normalCdf(-1.645) - 0.0499849) < 1e-4);
  });

  it("Kalman filter recovers positive drift on noisy upward trend", () => {
    const rng = createSeededRng(42);
    const prices: number[] = [];
    for (let i = 0; i < 100; i++) {
      prices.push(100 * Math.exp(0.0008 * i + sampleNormal(rng) * 0.001));
    }
    const ticks = makeSyntheticTicks(prices, 2);
    const kf = runKalmanFilter(ticks, 2);
    assert.ok(kf.driftPerSec > 0, `Expected positive drift, got ${kf.driftPerSec}`);
    assert.ok(kf.trendTStat > 1, `Expected strong positive t-stat, got ${kf.trendTStat}`);
    assert.equal(kf.denoisedSeries.length, prices.length);
    assert.ok(Number.isFinite(kf.denoisedPrice));
  });

  it("GARCH(1,1) stays strictly stationary and responds to volatility bursts", () => {
    const rng = createSeededRng(99);
    const calmRets = Array.from({ length: 120 }, () => sampleNormal(rng) * 0.0005);
    const stormyRets = [
      ...calmRets.slice(0, 100),
      ...Array.from({ length: 20 }, () => sampleNormal(rng) * 0.0045),
    ];
    const gCalm = fitGarch11(calmRets, 2, 0.25);
    const gStorm = fitGarch11(stormyRets, 2, 0.25);

    assert.ok(gCalm.persistence > 0 && gCalm.persistence < 1);
    assert.ok(gStorm.persistence > 0 && gStorm.persistence < 1);
    assert.ok(gStorm.sigmaPerSec > gCalm.sigmaPerSec * 2, "GARCH should react to recent vol spike");
  });

  it("Ornstein-Uhlenbeck detects stationarity and pulls back toward equilibrium", () => {
    const rng = createSeededRng(7);
    const prices: number[] = [];
    let x = Math.log(100);
    const mu = Math.log(100);
    for (let i = 0; i < 160; i++) {
      x = x + 0.22 * (mu - x) + sampleNormal(rng) * 0.004;
      prices.push(Math.exp(x));
    }
    // Push final price strongly above equilibrium
    prices[prices.length - 1] = 104;
    const ou = fitOrnsteinUhlenbeck(prices, 2);
    assert.equal(ou.isStationary, true);
    assert.ok(ou.deviationZScore > 1.5);
    assert.ok(ou.pullPerSec < 0, "Expected downward restoring pull when stretched high");
    assert.ok(ou.halfLifeSec !== null && ou.halfLifeSec > 0 && ou.halfLifeSec < 60);
  });

  it("Hurst exponent separates trending vs mean-reverting series", () => {
    const rng = createSeededRng(123);
    // Trending persistent AR(1) returns (phi = +0.55)
    const trendRets: number[] = [0];
    for (let i = 1; i < 200; i++) {
      trendRets.push(0.55 * (trendRets[i - 1] ?? 0) + sampleNormal(rng) * 0.001);
    }
    // Mean-reverting anti-persistent returns (phi = -0.5)
    const mrRets: number[] = [0];
    for (let i = 1; i < 200; i++) {
      mrRets.push(-0.5 * (mrRets[i - 1] ?? 0) + sampleNormal(rng) * 0.001);
    }
    const hTrend = estimateHurst(trendRets);
    const hMr = estimateHurst(mrRets);
    assert.ok(
      hTrend.hurst > hMr.hurst + 0.12,
      `Expected trending H (${hTrend.hurst.toFixed(3)}) > mean-reverting H (${hMr.hurst.toFixed(3)})`
    );
  });

  it("Markov 3-state HMM posteriors sum strictly to 1 with zero NaN", () => {
    const rng = createSeededRng(55);
    const bullRets = Array.from({ length: 80 }, () => 0.0015 + sampleNormal(rng) * 0.001);
    const m = runMarkovRegimeFilter(bullRets, 0.0012, 2);
    const sum = m.bullProb + m.rangeProb + m.bearProb;
    assert.ok(Math.abs(sum - 1) < 1e-6);
    assert.equal(m.dominant, "BULL");
  });

  it("Radix-2 FFT detects injected dominant cycle period", () => {
    // 128 samples at dt = 2s, injected wave period = 16s
    const rets = Array.from({ length: 128 }, (_, i) => Math.sin((2 * Math.PI * (i * 2)) / 16) * 0.002);
    const fft = runFftCycleAnalysis(rets, 2);
    assert.ok(fft.dominantPeriodSec !== null);
    assert.ok(
      Math.abs((fft.dominantPeriodSec ?? 0) - 16) <= 4,
      `Expected ~16s cycle, got ${fft.dominantPeriodSec}s`
    );
    assert.ok(fft.spectralClarity > 0.3);
  });

  it("Full snapshot & Monte Carlo quantiles remain monotonic and calibrated", () => {
    const spec = getInstrument("NVDA");
    assert.ok(spec);
    const rng = createSeededRng(2026);
    let p = spec.basePrice;
    const prices = Array.from({ length: 110 }, () => {
      p *= Math.exp(0.0002 + sampleNormal(rng) * 0.0012);
      return p;
    });
    const ticks = makeSyntheticTicks(prices, 2, (i) => (i % 3 === 0 ? -1 : 1));
    const tracker = new CalibrationTracker();
    const snap = computeQuantSnapshot({
      spec,
      ticks,
      source: "SIMULATED",
      sessionOpen: spec.basePrice,
      tracker,
    });

    for (const k of ["5s", "15s", "60s", "5m"] as const) {
      const f = snap.forecasts[k];
      assert.ok(f.p10 <= f.p25 && f.p25 <= f.p50 && f.p50 <= f.p75 && f.p75 <= f.p90, `Non-monotonic quantiles for ${k}`);
      const pSum = f.probUp + f.probFlat + f.probDown;
      assert.ok(Math.abs(pSum - 1) < 1e-6, `Probabilities sum to ${pSum} for ${k}`);
      assert.ok(
        f.probUp <= 0.8 && f.probDown <= 0.8,
        `Overconfident probability for ${k}: probUp=${f.probUp.toFixed(3)}, probDown=${f.probDown.toFixed(3)}`
      );
    }
    assert.ok(snap.risk.quarterKellyFraction >= 0 && snap.risk.quarterKellyFraction <= 0.15);
    assert.ok(snap.risk.cvar95Bps1m >= snap.risk.var95Bps1m);
    assert.ok(snap.indicators.rsi14 >= 0 && snap.indicators.rsi14 <= 100);
    assert.ok(logReturns(prices).length === prices.length - 1);
    assert.ok(computeIndicatorSuite(ticks).orderFlowImbalance > 0);
  });

  it("Financial news sentiment scorer handles bullish, bearish, and negation headlines", () => {
    const pos = scoreHeadlineSentiment("NVIDIA surges to record profit after earnings beat and upgrade");
    const neg = scoreHeadlineSentiment("Stock plunges amid fraud investigation and tariff warning");
    const negated = scoreHeadlineSentiment("Company not bullish on weak outlook");
    assert.equal(pos.label, "POSITIVE");
    assert.equal(neg.label, "NEGATIVE");
    assert.ok(negated.score < 0, `Expected negative score on negated bullish headline, got ${negated.score}`);
  });

  it("Walk-forward backtest markers produce honest out-of-sample ✅/❌ checks", () => {
    const pts = Array.from({ length: 80 }, (_, i) => ({
      ts: 1700000000000 + i * 60_000,
      price: 100 * Math.exp(0.0012 * i),
    }));
    const rec = computeWalkForwardMarkers(pts, 2, 8);
    assert.ok(rec.totalChecked >= 4 && rec.totalChecked <= 8);
    assert.equal(rec.correctCount, rec.totalChecked, "Monotonic uptrend should score 100% right");
    assert.equal(rec.accuracyPct, 100);
  });
});
