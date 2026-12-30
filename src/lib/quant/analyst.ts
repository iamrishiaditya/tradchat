import type {
  CalibrationStats,
  GarchResult,
  HorizonForecast,
  HorizonKey,
  HurstResult,
  IndicatorSuite,
  InstrumentSpec,
  KalmanState,
  MarketRegimeLabel,
  MarkovRegime,
  OuResult,
  PlainEnglishInsight,
  QuantSnapshot,
  SignalVerdict,
} from "../core/types";
import { clamp, roundTo } from "./math-utils";

export function classifyRegime(
  hurst: HurstResult,
  markov: MarkovRegime,
  ou: OuResult
): MarketRegimeLabel {
  if (hurst.interpretation === "MEAN_REVERTING" && ou.isStationary) {
    return "MEAN_REVERTING";
  }
  if (markov.dominant === "BULL" && markov.bullProb > 0.5 && hurst.hurst >= 0.48) {
    return "BULL_TREND";
  }
  if (markov.dominant === "BEAR" && markov.bearProb > 0.5 && hurst.hurst >= 0.48) {
    return "BEAR_TREND";
  }
  return "SIDEWAYS";
}

/**
 * Translates raw stochastic math outputs into crisp, human-friendly guidance
 * normal people can read in 3 seconds inside the chat & insight card.
 */
export function buildPlainEnglishInsight(params: {
  spec: InstrumentSpec;
  price: number;
  kalman: KalmanState;
  garch: GarchResult;
  ou: OuResult;
  hurst: HurstResult;
  markov: MarkovRegime;
  indicators: IndicatorSuite;
  forecasts: Record<HorizonKey, HorizonForecast>;
  calibration: CalibrationStats;
  edgeScore: number;
}): PlainEnglishInsight {
  const { spec, price, kalman, garch, ou, hurst, markov, indicators, forecasts, edgeScore } = params;
  const f60 = forecasts["60s"];

  // Map edgeScore + volatility storm check to crisp verdict
  let verdict: SignalVerdict = "NEUTRAL";
  let verdictLabel = "Choppy / Wait";
  let shortAction = "Patience — no strong edge yet";

  if (garch.regime === "STORM") {
    verdict = "VOLATILITY_CAUTION";
    verdictLabel = "Wild Swings";
    shortAction = "Caution — price is jumping fast";
  } else if (edgeScore >= 42 && f60.probUp >= 0.54) {
    verdict = "STRONG_BULL";
    verdictLabel = "Strong Upward Pull";
    shortAction = "Leaning clearly up — stay sized smartly";
  } else if (edgeScore >= 16) {
    verdict = "LEAN_BULL";
    verdictLabel = "Leaning Up";
    shortAction = "Mild upward edge";
  } else if (edgeScore <= -42 && f60.probDown >= 0.54) {
    verdict = "STRONG_BEAR";
    verdictLabel = "Strong Downward Pull";
    shortAction = "Sellers in control — caution on longs";
  } else if (edgeScore <= -16) {
    verdict = "LEAN_BEAR";
    verdictLabel = "Leaning Down";
    shortAction = "Mild downward pressure";
  }

  // Honest confidence %: dampened by Markov entropy & volatility storms
  const certainty = 1 - markov.entropy;
  const stormPenalty = garch.regime === "STORM" ? 18 : garch.regime === "ELEVATED" ? 8 : 0;
  const confidencePct = Math.round(
    clamp(42 + Math.abs(edgeScore) * 0.36 + certainty * 16 - stormPenalty, 28, 86)
  );

  // Build plain-English reasons (max 4 concise bullets)
  const reasons: string[] = [];

  if (indicators.orderFlowImbalance > 0.16) {
    reasons.push(`Buyers are outpacing sellers (${Math.round(indicators.orderFlowImbalance * 100)}% buy tilt on recent ticks).`);
  } else if (indicators.orderFlowImbalance < -0.16) {
    reasons.push(`Sellers are hitting bids harder (${Math.round(Math.abs(indicators.orderFlowImbalance) * 100)}% sell tilt right now).`);
  } else {
    reasons.push("Buyers and sellers are closely balanced — neither side dominates yet.");
  }

  if (kalman.trendTStat > 1.2) {
    reasons.push(`Smooth underlying trend is climbing (about +${roundTo(Math.abs(kalman.driftBpsPerMin), 1)} bps/min).`);
  } else if (kalman.trendTStat < -1.2) {
    reasons.push(`Smooth underlying trend is drifting lower (about -${roundTo(Math.abs(kalman.driftBpsPerMin), 1)} bps/min).`);
  } else {
    reasons.push("Short-term trend is mostly flat once tick noise is filtered out.");
  }

  if (hurst.interpretation === "MEAN_REVERTING" && ou.isStationary) {
    const dir = ou.deviationZScore > 0.8 ? "stretched high — prone to pull back" : ou.deviationZScore < -0.8 ? "dipped low — prone to bounce" : "near its fair center";
    reasons.push(`Price is acting snappy/mean-reverting and sits ${dir}.`);
  } else if (hurst.interpretation === "TRENDING") {
    reasons.push("Price moves are sticking together (trending mood) rather than snapping back.");
  }

  if (garch.regime === "STORM") {
    reasons.push(`Volatility spiked hard (~${roundTo(garch.annualizedVolPct, 0)}% annualized) — swings are much wider than usual.`);
  } else if (garch.regime === "CALM") {
    reasons.push("Volatility is calm, so projected price ranges stay relatively tight.");
  }

  const fmtP = (p: number) => `${spec.currencySymbol}${p.toFixed(spec.decimals)}`;
  const moveSign = f60.expectedReturnPct >= 0 ? "+" : "";
  const headline =
    verdict === "VOLATILITY_CAUTION"
      ? `${spec.displaySymbol} is whipping around — let dust settle`
      : verdict === "STRONG_BULL" || verdict === "LEAN_BULL"
        ? `${spec.displaySymbol} tilts higher over the next minute`
        : verdict === "STRONG_BEAR" || verdict === "LEAN_BEAR"
          ? `${spec.displaySymbol} tilts softer over the next minute`
          : `${spec.displaySymbol} is moving sideways — wait for a break`;

  const summary = `Our math model sees a ${Math.round(f60.probUp * 100)}% chance of higher prices in 60s (median ${fmtP(f60.p50)}, ${moveSign}${roundTo(f60.expectedReturnPct, 3)}%), with a normal range of ${fmtP(f60.p10)} to ${fmtP(f60.p90)}.`;

  const riskWarning =
    garch.regime === "STORM"
      ? "Elevated swing risk: widen stops or stay on the sidelines until volatility cools."
      : `Typical 1-minute downside swing (95% VaR): about -${roundTo(f60.expectedReturnBps < 0 ? Math.abs(f60.p10 / price - 1) * 10000 : Math.abs(1 - f60.p10 / price) * 10000, 1)} bps.`;

  const invalidationText =
    edgeScore >= 0
      ? `This upward call breaks if price slips cleanly below ${fmtP(f60.p10)} with rising sell flow.`
      : `This downward view breaks if buyers push price firmly above ${fmtP(f60.p90)}.`;

  // Simple 0..100 traffic-light meters for non-quant traders
  const momentumVal = Math.round(clamp(indicators.rsi14, 5, 95));
  const trendVal = Math.round(clamp(50 + kalman.trendTStat * 18, 5, 95));
  const buyersVal = Math.round(clamp(50 + indicators.orderFlowImbalance * 45, 5, 95));
  const calmnessVal = Math.round(
    garch.regime === "CALM" ? 86 : garch.regime === "NORMAL" ? 68 : garch.regime === "ELEVATED" ? 42 : 18
  );

  return {
    verdict,
    verdictLabel,
    shortAction,
    confidencePct,
    edgeScore,
    headline,
    summary,
    reasons: reasons.slice(0, 4),
    riskWarning,
    invalidationText,
    simpleMeters: {
      momentum: {
        label: momentumVal > 62 ? "Hot" : momentumVal < 38 ? "Cool" : "Steady",
        value: momentumVal,
        tone: momentumVal > 58 ? "bull" : momentumVal < 42 ? "bear" : "neutral",
      },
      trend: {
        label: trendVal > 62 ? "Climbing" : trendVal < 38 ? "Slipping" : "Flat",
        value: trendVal,
        tone: trendVal > 58 ? "bull" : trendVal < 42 ? "bear" : "neutral",
      },
      buyers: {
        label: buyersVal > 60 ? "Buying" : buyersVal < 40 ? "Selling" : "Even",
        value: buyersVal,
        tone: buyersVal > 58 ? "bull" : buyersVal < 42 ? "bear" : "neutral",
      },
      calmness: {
        label: garch.regime === "CALM" ? "Calm" : garch.regime === "NORMAL" ? "Normal" : garch.regime === "ELEVATED" ? "Jumpy" : "Stormy",
        value: calmnessVal,
        tone: calmnessVal >= 60 ? "bull" : calmnessVal >= 38 ? "neutral" : "bear",
      },
    },
  };
}

/**
 * Generates an instant, grounded local AI reply inside the stock group chat
 * whenever a user asks `@AI ...` (works 100% offline with real live numbers!).
 */
export function generateLocalAiChatReply(
  prompt: string,
  spec: InstrumentSpec,
  snap: QuantSnapshot
): { text: string; bullets: string[] } {
  const q = prompt.toLowerCase();
  const fmtP = (p: number) => `${spec.currencySymbol}${p.toFixed(spec.decimals)}`;
  const f5 = snap.forecasts["5s"];
  const f15 = snap.forecasts["15s"];
  const f60 = snap.forecasts["60s"];
  const f5m = snap.forecasts["5m"];

  if (q.includes("math") || q.includes("formula") || q.includes("kalman") || q.includes("garch") || q.includes("hurst")) {
    return {
      text: `Here is the live quant breakdown for ${spec.displaySymbol} right now (computed in ${snap.computeMs.toFixed(1)} ms):`,
      bullets: [
        `Kalman Filter: denoised ${fmtP(snap.kalman.denoisedPrice)}, drift ${roundTo(snap.kalman.driftBpsPerMin, 1)} bps/min (t = ${roundTo(snap.kalman.trendTStat, 2)}).`,
        `GARCH(1,1): α=${roundTo(snap.garch.alpha, 3)}, β=${roundTo(snap.garch.beta, 3)}, vol ${roundTo(snap.garch.annualizedVolPct, 1)}% (${snap.garch.regime}).`,
        `Hurst H=${roundTo(snap.hurst.hurst, 2)} (${snap.hurst.interpretation.toLowerCase().replace("_", " ")}) · OU z=${roundTo(snap.ou.deviationZScore, 2)}.`,
        `Markov Posterior: Bull ${Math.round(snap.markov.bullProb * 100)}% / Range ${Math.round(snap.markov.rangeProb * 100)}% / Bear ${Math.round(snap.markov.bearProb * 100)}%.`,
      ],
    };
  }

  if (q.includes("risk") || q.includes("stop") || q.includes("safe") || q.includes("size") || q.includes("kelly")) {
    return {
      text: `Risk check on ${spec.displaySymbol}: volatility is ${snap.garch.regime.toLowerCase()} (~${roundTo(snap.garch.annualizedVolPct, 1)}% annualized). Stay disciplined — no trade is guaranteed.`,
      bullets: [
        `95% 1-min VaR: -${roundTo(snap.risk.var95Bps1m, 1)} bps · Expected Shortfall (CVaR): -${roundTo(snap.risk.cvar95Bps1m, 1)} bps.`,
        `Suggested Quarter-Kelly cap: ${roundTo(snap.risk.quarterKellyFraction * 100, 1)}% of paper/risk capital.`,
        `Illustrative stop / target: ${snap.risk.suggestedStopBps} bps stop vs ${snap.risk.suggestedTargetBps} bps target (${roundTo(snap.risk.riskRewardRatio, 2)}:1 R:R).`,
        `Live track record: ${snap.calibration.overallHitRatePct}% hit rate (Brier ${snap.calibration.overallBrierScore}) across ${snap.calibration.totalGraded} graded calls.`,
      ],
    };
  }

  if (q.includes("target") || q.includes("5s") || q.includes("15s") || q.includes("60s") || q.includes("next") || q.includes("how much")) {
    return {
      text: `Probabilistic forecast ranges for ${spec.displaySymbol} from ${fmtP(snap.price)} (512 antithetic Student-t Monte Carlo paths):`,
      bullets: [
        `Next 5s: ${fmtP(f5.p50)} (${f5.expectedReturnBps >= 0 ? "+" : ""}${roundTo(f5.expectedReturnBps, 1)} bps) · P10–P90 ${fmtP(f5.p10)}–${fmtP(f5.p90)}`,
        `Next 15s: ${fmtP(f15.p50)} (${f15.expectedReturnBps >= 0 ? "+" : ""}${roundTo(f15.expectedReturnBps, 1)} bps) · P10–P90 ${fmtP(f15.p10)}–${fmtP(f15.p90)}`,
        `Next 60s: ${fmtP(f60.p50)} (${f60.expectedReturnBps >= 0 ? "+" : ""}${roundTo(f60.expectedReturnBps, 1)} bps) · ${Math.round(f60.probUp * 100)}% chance higher`,
        `Next 5m: ${fmtP(f5m.p50)} (${f5m.expectedReturnBps >= 0 ? "+" : ""}${roundTo(f5m.expectedReturnBps, 1)} bps) · ${Math.round(f5m.probUp * 100)}% chance higher`,
      ],
    };
  }

  return {
    text: `${snap.insight.verdictLabel} (${snap.insight.confidencePct}% confidence) on ${spec.displaySymbol} at ${fmtP(snap.price)}. ${snap.insight.summary}`,
    bullets: [
      ...snap.insight.reasons.slice(0, 2),
      `Next 5s / 60s median: ${fmtP(f5.p50)} / ${fmtP(f60.p50)}.`,
      snap.insight.invalidationText,
    ],
  };
}
