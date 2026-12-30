import type { FftResult, FftSpectrumBin, IndicatorSuite, MarketTick } from "../core/types";
import { clamp, emaSeries, finiteOr, mean, std } from "./math-utils";

/**
 * In-place iterative Radix-2 Cooley-Tukey Fast Fourier Transform.
 * Assumes re.length === im.length === 2^k.
 */
function fftRadix2(re: number[], im: number[]): void {
  const n = re.length;
  if (n <= 1) return;

  // Bit-reversal permutation
  let j = 0;
  for (let i = 1; i < n; i++) {
    let bit = n >> 1;
    while (j & bit) {
      j ^= bit;
      bit >>= 1;
    }
    j ^= bit;
    if (i < j) {
      const tr = re[i] ?? 0;
      const ti = im[i] ?? 0;
      re[i] = re[j] ?? 0;
      im[i] = im[j] ?? 0;
      re[j] = tr;
      im[j] = ti;
    }
  }

  for (let len = 2; len <= n; len <<= 1) {
    const half = len >> 1;
    const angle = (-2 * Math.PI) / len;
    const wLenR = Math.cos(angle);
    const wLenI = Math.sin(angle);

    for (let i = 0; i < n; i += len) {
      let wR = 1;
      let wI = 0;
      for (let k = 0; k < half; k++) {
        const uR = re[i + k] ?? 0;
        const uI = im[i + k] ?? 0;
        const vR0 = re[i + k + half] ?? 0;
        const vI0 = im[i + k + half] ?? 0;
        const vR = vR0 * wR - vI0 * wI;
        const vI = vR0 * wI + vI0 * wR;

        re[i + k] = uR + vR;
        im[i + k] = uI + vI;
        re[i + k + half] = uR - vR;
        im[i + k + half] = uI - vI;

        const nextWR = wR * wLenR - wI * wLenI;
        wI = wR * wLenI + wI * wLenR;
        wR = nextWR;
      }
    }
  }
}

/**
 * Extracts dominant short-term cycle period and normalized power spectral
 * density from Hann-windowed, detrended log-returns using Radix-2 FFT.
 */
export function runFftCycleAnalysis(
  returns: readonly number[],
  dtSec: number
): FftResult {
  const safeDt = clamp(dtSec, 0.25, 86_400);
  if (returns.length < 32) {
    return {
      dominantPeriodSec: null,
      spectralClarity: 0,
      bins: [],
    };
  }

  const targetN = returns.length >= 128 ? 128 : 64;
  const slice = returns.slice(-Math.min(returns.length, targetN));
  const m = mean(slice);

  const re = new Array<number>(targetN).fill(0);
  const im = new Array<number>(targetN).fill(0);

  // Apply Hann window to eliminate spectral leakage
  const len = slice.length;
  for (let i = 0; i < len; i++) {
    const hann = 0.5 * (1 - Math.cos((2 * Math.PI * i) / Math.max(1, len - 1)));
    re[i] = ((slice[i] ?? 0) - m) * hann;
  }

  fftRadix2(re, im);

  // Positive frequencies excluding DC (k=0) and Nyquist extreme
  const halfN = targetN >> 1;
  const powers: { k: number; periodSec: number; power: number }[] = [];
  let maxPower = 0;
  let totalPower = 0;

  for (let k = 2; k < halfN; k++) {
    const rr = re[k] ?? 0;
    const ii = im[k] ?? 0;
    const p = rr * rr + ii * ii;
    const freqHz = k / (targetN * safeDt);
    const periodSec = freqHz > 0 ? 1 / freqHz : 0;
    if (periodSec < safeDt * 3 || periodSec > targetN * safeDt * 0.6) continue;
    powers.push({ k, periodSec, power: p });
    totalPower += p;
    if (p > maxPower) maxPower = p;
  }

  if (powers.length === 0 || maxPower <= 1e-18) {
    return { dominantPeriodSec: null, spectralClarity: 0, bins: [] };
  }

  // Normalized Shannon spectral entropy -> clarity = 1 - H / ln(M)
  let h = 0;
  for (const item of powers) {
    const pNorm = item.power / Math.max(1e-18, totalPower);
    if (pNorm > 1e-12) h -= pNorm * Math.log(pNorm);
  }
  const clarity = clamp(1 - h / Math.max(1e-9, Math.log(powers.length)), 0, 1);

  const sortedByPower = [...powers].sort((a, b) => b.power - a.power);
  const dominant = sortedByPower[0];

  // Return compact 16-bin spectrum sorted by increasing period for chart rendering
  const topBins: FftSpectrumBin[] = powers
    .slice(0, 16)
    .map((b) => ({
      periodSec: Math.round(b.periodSec),
      power: finiteOr(b.power / maxPower, 0),
    }));

  return {
    dominantPeriodSec: dominant && clarity > 0.08 ? Math.round(dominant.periodSec) : null,
    spectralClarity: finiteOr(clarity, 0),
    bins: topBins,
  };
}

/**
 * Computes classic microstructure and technical indicators from live ticks:
 * Wilder RSI(14), MACD(12,26,9), Bollinger %B & Bandwidth(20,2), VWAP & z-score,
 * ATR proxy in bps, tick-rule Order-Flow Imbalance (OFI), and volume surge z-score.
 */
export function computeIndicatorSuite(ticks: readonly MarketTick[]): IndicatorSuite {
  const n = ticks.length;
  if (n < 5) {
    const lastPrice = ticks[n - 1]?.price ?? 0;
    return {
      rsi14: 50,
      macd: 0,
      macdSignal: 0,
      macdHist: 0,
      macdHistSlope: 0,
      bollingerPctB: 0.5,
      bollingerBandwidthPct: 0,
      vwap: lastPrice,
      vwapDeviationPct: 0,
      atrBps: 5,
      orderFlowImbalance: 0,
      volumeSurgeZ: 0,
    };
  }

  const prices = ticks.map((t) => t.price);
  const lastPrice = prices[n - 1] ?? 0;

  // 1. Wilder-smoothed RSI(14)
  const rsiPeriod = Math.min(14, Math.max(2, n - 2));
  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= rsiPeriod; i++) {
    const diff = (prices[i] ?? 0) - (prices[i - 1] ?? 0);
    if (diff > 0) avgGain += diff;
    else avgLoss -= diff;
  }
  avgGain /= rsiPeriod;
  avgLoss /= rsiPeriod;

  for (let i = rsiPeriod + 1; i < n; i++) {
    const diff = (prices[i] ?? 0) - (prices[i - 1] ?? 0);
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (rsiPeriod - 1) + gain) / rsiPeriod;
    avgLoss = (avgLoss * (rsiPeriod - 1) + loss) / rsiPeriod;
  }

  const rs = avgLoss < 1e-12 ? (avgGain > 0 ? 100 : 1) : avgGain / avgLoss;
  const rsi14 = clamp(100 - 100 / (1 + rs), 0, 100);

  // 2. MACD(12, 26, 9)
  const ema12 = emaSeries(prices, 12);
  const ema26 = emaSeries(prices, 26);
  const macdLine = ema12.map((v, i) => v - (ema26[i] ?? v));
  const signalLine = emaSeries(macdLine, 9);
  const lastIdx = macdLine.length - 1;
  const macd = macdLine[lastIdx] ?? 0;
  const macdSignal = signalLine[lastIdx] ?? 0;
  const macdHist = macd - macdSignal;
  const prevHist =
    lastIdx >= 2
      ? (macdLine[lastIdx - 2] ?? 0) - (signalLine[lastIdx - 2] ?? 0)
      : macdHist;
  const macdHistSlope = macdHist - prevHist;

  // 3. Bollinger Bands (20, 2)
  const bbWindow = prices.slice(-Math.min(n, 20));
  const bbMean = mean(bbWindow);
  const bbStd = std(bbWindow, 0);
  const bbUpper = bbMean + 2 * bbStd;
  const bbLower = bbMean - 2 * bbStd;
  const bbWidth = Math.max(1e-9, bbUpper - bbLower);
  const bollingerPctB = clamp((lastPrice - bbLower) / bbWidth, -0.4, 1.4);
  const bollingerBandwidthPct = bbMean > 0 ? (bbWidth / bbMean) * 100 : 0;

  // 4. Session VWAP & deviation
  let pvSum = 0;
  let volSum = 0;
  for (let i = 0; i < n; i++) {
    const t = ticks[i];
    if (!t) continue;
    const v = Math.max(1e-6, t.volume);
    pvSum += t.price * v;
    volSum += v;
  }
  const vwap = volSum > 0 ? pvSum / volSum : lastPrice;
  const vwapDeviationPct = vwap > 0 ? ((lastPrice - vwap) / vwap) * 100 : 0;

  // 5. ATR proxy (mean absolute tick range + spread in bps)
  const atrWindow = ticks.slice(-Math.min(n, 15));
  let rangeSum = 0;
  for (let i = 1; i < atrWindow.length; i++) {
    const curr = atrWindow[i];
    const prev = atrWindow[i - 1];
    if (!curr || !prev) continue;
    const spread = Math.max(0, curr.ask - curr.bid);
    rangeSum += Math.max(Math.abs(curr.price - prev.price), spread);
  }
  const atrAbs = rangeSum / Math.max(1, atrWindow.length - 1);
  const atrBps = lastPrice > 0 ? (atrAbs / lastPrice) * 10000 : 5;

  // 6. Microstructure Order-Flow Imbalance (OFI) from tick-rule signed volume
  const ofiWindow = ticks.slice(-Math.min(n, 24));
  let buyVol = 0;
  let sellVol = 0;
  for (const t of ofiWindow) {
    if (t.side > 0) buyVol += t.volume;
    else if (t.side < 0) sellVol += t.volume;
    else {
      buyVol += t.volume * 0.5;
      sellVol += t.volume * 0.5;
    }
  }
  const totalOfiVol = buyVol + sellVol;
  const orderFlowImbalance =
    totalOfiVol > 0 ? clamp((buyVol - sellVol) / totalOfiVol, -1, 1) : 0;

  // 7. Volume surge z-score (recent 5 ticks vs baseline)
  const vols = ticks.map((t) => t.volume);
  const recentVol = mean(vols.slice(-Math.min(vols.length, 5)));
  const baseVols = vols.slice(0, Math.max(5, vols.length - 5));
  const baseVolMean = mean(baseVols);
  const baseVolStd = Math.max(1e-6, std(baseVols, 0));
  const volumeSurgeZ = clamp((recentVol - baseVolMean) / baseVolStd, -3, 5);

  return {
    rsi14: finiteOr(rsi14, 50),
    macd: finiteOr(macd, 0),
    macdSignal: finiteOr(macdSignal, 0),
    macdHist: finiteOr(macdHist, 0),
    macdHistSlope: finiteOr(macdHistSlope, 0),
    bollingerPctB: finiteOr(bollingerPctB, 0.5),
    bollingerBandwidthPct: finiteOr(bollingerBandwidthPct, 0),
    vwap: finiteOr(vwap, lastPrice),
    vwapDeviationPct: finiteOr(vwapDeviationPct, 0),
    atrBps: finiteOr(atrBps, 5),
    orderFlowImbalance: finiteOr(orderFlowImbalance, 0),
    volumeSurgeZ: finiteOr(volumeSurgeZ, 0),
  };
}
