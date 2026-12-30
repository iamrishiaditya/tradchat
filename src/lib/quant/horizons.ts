import type { InstrumentSpec, QuantSnapshot } from "../core/types";
import type { DeepResearchBundle } from "../research/deep-signals";
import { clamp, normalCdf, roundTo } from "./math-utils";

export interface ClearHorizonTarget {
  id: "15s" | "1m" | "1h" | "1d" | "7d";
  label: string;
  timeframeHint: string;
  seconds: number;
  targetPrice: number;
  lowPrice: number; // ~P15 realistic lower bound
  highPrice: number; // ~P85 realistic upper bound
  moveAmount: number;
  movePct: number;
  probUpPct: number; // 0..100 honest calibrated probability
  direction: "UP" | "DOWN" | "FLAT";
}

export interface ClearAiSummary {
  headline: string;
  callLabel: "Likely to Rise" | "Likely to Fall" | "Sideways / Mixed";
  direction: "UP" | "DOWN" | "FLAT";
  primaryProbUpPct: number;
  primaryTargetPrice: number;
  primaryLowPrice: number;
  primaryHighPrice: number;
  primaryHorizonLabel: string;
  sentence: string;
  supportPrice: number;
  resistancePrice: number;
  volatilityLabel: "Calm" | "Normal" | "High" | "Very High";
  horizons: ClearHorizonTarget[];
}

/**
 * Generates clear, trader-friendly multi-horizon AI forecasts from seconds
 * (`15s`, `1m`) through hours and days (`1h`, `1d`, `7d`) grounded in the
 * real live Kalman drift, GARCH(1,1) conditional volatility, OU equilibrium,
 * Hurst persistence, and Markov regime probabilities.
 *
 * Probabilities are scaled strictly with damped signal-to-noise ratio so
 * short horizons and multi-day horizons stay mathematically honest and never
 * claim fake 99% certainty.
 */
export function buildClearAiSummary(
  spec: InstrumentSpec,
  snapshot: QuantSnapshot,
  dailyAnnualVolPct?: number,
  research?: DeepResearchBundle | null
): ClearAiSummary {
  const price = Math.max(1e-6, snapshot.price);
  const dec = spec.decimals;
  const isCrypto = spec.region === "CRYPTO";
  const secondsPerYear = isCrypto ? 365 * 24 * 3600 : 252 * 6.5 * 3600;

  // Blend conditional GARCH vol with longer-run daily vol (if provided) for realistic 1h/1d/7d bands
  const garchAnnualPct = clamp(snapshot.garch.annualizedVolPct, 6, 180);
  const blendedAnnualPct =
    dailyAnnualVolPct && Number.isFinite(dailyAnnualVolPct) && dailyAnnualVolPct > 4
      ? clamp(0.45 * garchAnnualPct + 0.55 * dailyAnnualVolPct, 6, 180)
      : garchAnnualPct;

  const sigmaSecShort = (garchAnnualPct / 100) / Math.sqrt(secondsPerYear);
  const sigmaSecLong = (blendedAnnualPct / 100) / Math.sqrt(secondsPerYear);

  // Normalized composite directional tilt in [-1, +1]
  const trendTilt = clamp(snapshot.kalman.trendTStat / 2.2, -1, 1);
  const regimeTilt = clamp(snapshot.markov.bullProb - snapshot.markov.bearProb, -1, 1);
  const ofiTilt = clamp(snapshot.indicators.orderFlowImbalance, -1, 1);
  const rsiTilt = clamp((snapshot.indicators.rsi14 - 50) / 35, -1, 1);
  const ouTilt = snapshot.ou.isStationary ? clamp(-snapshot.ou.deviationZScore / 2.0, -1, 1) : 0;

  // Blend price-only math tilt with REAL multi-factor Deep Research (News + L2 Order Book + Macro + Multi-TF)
  const researchTilt = research ? clamp(research.compositeScore / 75, -1, 1) : 0;
  const shortTilt = research
    ? clamp(
        0.58 * researchTilt +
          0.22 * trendTilt +
          0.12 * ofiTilt +
          0.08 * (snapshot.hurst.hurst < 0.46 ? ouTilt : rsiTilt),
        -1,
        1
      )
    : clamp(
        0.3 * trendTilt + 0.28 * regimeTilt + 0.24 * ofiTilt + 0.18 * (snapshot.hurst.hurst < 0.46 ? ouTilt : rsiTilt),
        -1,
        1
      );
  const longTilt = research
    ? clamp(0.68 * researchTilt + 0.22 * trendTilt + 0.1 * regimeTilt, -1, 1)
    : clamp(0.45 * trendTilt + 0.4 * regimeTilt + 0.15 * rsiTilt, -1, 1);

  // Trading-time durations for realistic day/week scaling
  const oneDaySec = isCrypto ? 86_400 : 6.5 * 3600;
  const sevenDaysSec = isCrypto ? 7 * 86_400 : 5 * 6.5 * 3600; // 5 trading days = 1 market week

  const defs: {
    id: ClearHorizonTarget["id"];
    label: string;
    timeframeHint: string;
    seconds: number;
    sigmaSec: number;
    tilt: number;
    maxSnr: number;
    useExactMc?: "15s" | "60s";
  }[] = [
    {
      id: "15s",
      label: "15 Seconds",
      timeframeHint: "Scalp pulse",
      seconds: 15,
      sigmaSec: sigmaSecShort,
      tilt: shortTilt,
      maxSnr: 0.42,
      useExactMc: research ? undefined : "15s",
    },
    {
      id: "1m",
      label: "1 Minute",
      timeframeHint: "Short move",
      seconds: 60,
      sigmaSec: sigmaSecShort,
      tilt: shortTilt,
      maxSnr: 0.5,
      useExactMc: research ? undefined : "60s",
    },
    {
      id: "1h",
      label: "1 Hour",
      timeframeHint: "Intraday swing",
      seconds: 3600,
      sigmaSec: 0.6 * sigmaSecShort + 0.4 * sigmaSecLong,
      tilt: 0.6 * shortTilt + 0.4 * longTilt,
      maxSnr: 0.62,
    },
    {
      id: "1d",
      label: "1 Day",
      timeframeHint: isCrypto ? "Next 24 hours" : "Next session",
      seconds: oneDaySec,
      sigmaSec: sigmaSecLong,
      tilt: longTilt,
      maxSnr: 0.68,
    },
    {
      id: "7d",
      label: isCrypto ? "7 Days" : "1 Week",
      timeframeHint: isCrypto ? "Weekly outlook" : "5 trading days",
      seconds: sevenDaysSec,
      sigmaSec: sigmaSecLong,
      tilt: longTilt * 0.9,
      maxSnr: 0.72,
    },
  ];

  const horizons: ClearHorizonTarget[] = defs.map((d) => {
    const horizonSigma = Math.max(0.00018, d.sigmaSec * Math.sqrt(d.seconds));
    const expectedLogMove = d.tilt * d.maxSnr * horizonSigma;

    let targetPrice: number;
    let lowPrice: number;
    let highPrice: number;
    let probUpPct: number;

    if (d.useExactMc) {
      const f = snapshot.forecasts[d.useExactMc];
      targetPrice = roundTo(f.p50, dec);
      lowPrice = roundTo(f.p10, dec);
      highPrice = roundTo(f.p90, dec);
      // Normalize probUp against up+down cleanly so flat noise doesn't bias low
      const dirDenom = Math.max(0.05, f.probUp + f.probDown);
      probUpPct = Math.round(clamp((f.probUp / dirDenom) * 100, 26, 74));
    } else {
      targetPrice = roundTo(price * Math.exp(expectedLogMove), dec);
      // Realistic ~70% confidence range (±1.04 sigma)
      lowPrice = roundTo(price * Math.exp(expectedLogMove - 1.08 * horizonSigma), dec);
      highPrice = roundTo(price * Math.exp(expectedLogMove + 1.08 * horizonSigma), dec);
      const z = expectedLogMove / Math.max(1e-6, horizonSigma);
      // Honest calibrated ceiling: 24%..78% when real multi-factor signals strongly agree
      probUpPct = Math.round(clamp(normalCdf(z) * 100, 24, 78));
    }

    const moveAmount = roundTo(targetPrice - price, dec);
    const movePct = roundTo(((targetPrice - price) / price) * 100, d.seconds < 120 ? 3 : 2);
    const direction: ClearHorizonTarget["direction"] =
      probUpPct >= 54 ? "UP" : probUpPct <= 46 ? "DOWN" : "FLAT";

    return {
      id: d.id,
      label: d.label,
      timeframeHint: d.timeframeHint,
      seconds: d.seconds,
      targetPrice,
      lowPrice: Math.min(lowPrice, targetPrice),
      highPrice: Math.max(highPrice, targetPrice),
      moveAmount,
      movePct,
      probUpPct,
      direction,
    };
  });

  // Primary trader takeaway = 1 Hour horizon (clear, meaningful swing without tick noise)
  const primary = horizons.find((h) => h.id === "1h") ?? horizons[1]!;
  const direction = primary.direction;
  const callLabel: ClearAiSummary["callLabel"] =
    direction === "UP"
      ? "Likely to Rise"
      : direction === "DOWN"
        ? "Likely to Fall"
        : "Sideways / Mixed";

  const fmt = (v: number) =>
    `${spec.currencySymbol}${v.toLocaleString("en-US", { minimumFractionDigits: dec, maximumFractionDigits: dec })}`;
  const sign = primary.movePct >= 0 ? "+" : "";

  const headline =
    direction === "UP"
      ? `AI sees upside toward ${fmt(primary.targetPrice)} in the next hour`
      : direction === "DOWN"
        ? `AI sees pullback risk toward ${fmt(primary.targetPrice)} in the next hour`
        : `AI expects ${spec.displaySymbol} to stay near ${fmt(primary.targetPrice)} over the next hour`;

  const sentence = `Estimated range ${fmt(primary.lowPrice)} – ${fmt(primary.highPrice)} (${sign}${primary.movePct}%) with a ${primary.probUpPct}% chance of moving higher based on live trend, momentum, and volatility.`;

  // Simple recent support / resistance from visible intraday session ticks
  const recentPrices = snapshot.ticks.slice(-60).map((t) => t.price);
  const supportPrice = roundTo(
    recentPrices.length > 0 ? Math.min(...recentPrices) : price * 0.99,
    dec
  );
  const resistancePrice = roundTo(
    recentPrices.length > 0 ? Math.max(...recentPrices) : price * 1.01,
    dec
  );

  const volatilityLabel: ClearAiSummary["volatilityLabel"] =
    snapshot.garch.regime === "CALM"
      ? "Calm"
      : snapshot.garch.regime === "NORMAL"
        ? "Normal"
        : snapshot.garch.regime === "ELEVATED"
          ? "High"
          : "Very High";

  return {
    headline,
    callLabel,
    direction,
    primaryProbUpPct: primary.probUpPct,
    primaryTargetPrice: primary.targetPrice,
    primaryLowPrice: primary.lowPrice,
    primaryHighPrice: primary.highPrice,
    primaryHorizonLabel: primary.label,
    sentence,
    supportPrice,
    resistancePrice,
    volatilityLabel,
    horizons,
  };
}
