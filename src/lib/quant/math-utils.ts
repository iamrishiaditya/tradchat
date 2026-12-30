/**
 * Pure, numerically stable mathematical utilities shared across the TradePulse
 * quant engine. Zero external dependencies so it runs identically on Node.js,
 * Edge/Cloudflare Workers, browsers, and Tauri webviews.
 */

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

export function finiteOr(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback;
}

export function roundTo(value: number, decimals: number): number {
  if (!Number.isFinite(value)) return 0;
  const factor = Math.pow(10, clamp(Math.floor(decimals), 0, 10));
  return Math.round(value * factor) / factor;
}

export function mean(values: readonly number[]): number {
  if (values.length === 0) return 0;
  let sum = 0;
  for (let i = 0; i < values.length; i++) {
    sum += values[i] ?? 0;
  }
  return sum / values.length;
}

export function variance(values: readonly number[], ddof = 1): number {
  const n = values.length;
  if (n <= ddof) return 0;
  const m = mean(values);
  let sumSq = 0;
  for (let i = 0; i < n; i++) {
    const d = (values[i] ?? 0) - m;
    sumSq += d * d;
  }
  return sumSq / (n - ddof);
}

export function std(values: readonly number[], ddof = 1): number {
  return Math.sqrt(Math.max(0, variance(values, ddof)));
}

export function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

/** Robust scale estimator: 1.4826 * MAD */
export function madStd(values: readonly number[]): number {
  if (values.length < 3) return std(values);
  const med = median(values);
  const absDev = values.map((v) => Math.abs(v - med));
  const scaled = 1.4826 * median(absDev);
  return scaled > 0 ? scaled : std(values);
}

export function quantile(sortedValues: readonly number[], q: number): number {
  const n = sortedValues.length;
  if (n === 0) return 0;
  if (n === 1) return sortedValues[0] ?? 0;
  const clampedQ = clamp(q, 0, 1);
  const pos = clampedQ * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const frac = pos - lo;
  return (sortedValues[lo] ?? 0) * (1 - frac) + (sortedValues[hi] ?? 0) * frac;
}

export function logReturns(prices: readonly number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < prices.length; i++) {
    const p0 = prices[i - 1] ?? 0;
    const p1 = prices[i] ?? 0;
    if (p0 > 0 && p1 > 0) {
      out.push(Math.log(p1 / p0));
    } else {
      out.push(0);
    }
  }
  return out;
}

export function logSumExp(logValues: readonly number[]): number {
  if (logValues.length === 0) return -Infinity;
  let maxVal = -Infinity;
  for (let i = 0; i < logValues.length; i++) {
    const v = logValues[i] ?? -Infinity;
    if (v > maxVal) maxVal = v;
  }
  if (!Number.isFinite(maxVal)) return maxVal;
  let sum = 0;
  for (let i = 0; i < logValues.length; i++) {
    sum += Math.exp((logValues[i] ?? -Infinity) - maxVal);
  }
  return maxVal + Math.log(sum);
}

/**
 * Standard normal CDF using Abramowitz-Stegun 7.1.26 approximation.
 * Max absolute error < 1.5e-7.
 */
export function normalCdf(x: number): number {
  if (!Number.isFinite(x)) return x > 0 ? 1 : 0;
  const sign = x < 0 ? -1 : 1;
  const absX = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * absX);
  const y =
    1 -
    (((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t +
      0.254829592) *
      t) *
      Math.exp(-absX * absX);
  return 0.5 * (1 + sign * y);
}

/** Standard normal PDF. */
export function normalPdf(x: number): number {
  return Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);
}

/**
 * Fast, deterministic PRNG (Mulberry32) used so Monte Carlo paths stay
 * reproducible per symbol/tick bucket with zero UI flicker.
 */
export function createSeededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function hashStringToSeed(input: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/**
 * Generates one standard normal sample via Box-Muller transform.
 */
export function sampleNormal(rng: () => number): number {
  const u1 = Math.max(1e-12, rng());
  const u2 = rng();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/**
 * Generates a standardized Student-t random variate (variance = 1) with df > 2
 * using sum-of-squares chi-square for integer df (exact for df = 5 -> fat tails
 * matching empirical intraday equity returns).
 */
export function sampleStandardizedStudentT(rng: () => number, df = 5): number {
  const safeDf = Math.max(3, Math.round(df));
  const z = sampleNormal(rng);
  let chi2 = 0;
  for (let i = 0; i < safeDf; i++) {
    const g = sampleNormal(rng);
    chi2 += g * g;
  }
  const rawT = z / Math.sqrt(Math.max(1e-9, chi2 / safeDf));
  const unitStdScale = Math.sqrt((safeDf - 2) / safeDf);
  return clamp(rawT * unitStdScale, -8, 8);
}

/** Exponential moving average series. */
export function emaSeries(values: readonly number[], period: number): number[] {
  if (values.length === 0) return [];
  const k = 2 / (Math.max(1, period) + 1);
  const out: number[] = [values[0] ?? 0];
  for (let i = 1; i < values.length; i++) {
    const prev = out[i - 1] ?? 0;
    const curr = values[i] ?? 0;
    out.push(curr * k + prev * (1 - k));
  }
  return out;
}
