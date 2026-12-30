import type {
  DataSourceMode,
  InstrumentSpec,
  MarketTick,
  QuantSnapshot,
  RoomSummary,
} from "../core/types";
import { CalibrationTracker } from "../quant/calibration";
import { computeQuantSnapshot } from "../quant/engine";
import { clamp, createSeededRng, hashStringToSeed, roundTo, sampleNormal } from "../quant/math-utils";
import {
  chartSeriesToTicks,
  fetchGlobalChart,
  specFromLiveSeries,
  type ChartRange,
  type LiveChartSeries,
} from "./global-market";
import { INSTRUMENTS, getInstrument } from "./instruments";

interface SeriesState {
  spec: InstrumentSpec;
  sessionOpen: number;
  ticks: MarketTick[];
  currentVolMult: number;
  latentRegime: -1 | 0 | 1;
  ticksInRegime: number;
  onlineTraders: number;
  lastStepTs: number;
  source: DataSourceMode;
  rng: () => number;
}

const MAX_TICKS = 180;
const SIM_DT_SEC = 2;

export interface RoomMarketPayload {
  spec: InstrumentSpec;
  snapshot: QuantSnapshot;
  chart: LiveChartSeries;
  onlineTraders: number;
}

class MarketFeedEngine {
  private states = new Map<string, SeriesState>();
  private calibration = new CalibrationTracker();
  private initialized = false;

  private ensureInit(): void {
    if (this.initialized) return;
    this.initialized = true;
    const now = Date.now();
    for (const spec of INSTRUMENTS) {
      this.states.set(spec.symbol, this.createSeededSeries(spec, now));
    }
  }

  private createSeededSeries(spec: InstrumentSpec, now: number): SeriesState {
    const rng = createSeededRng(hashStringToSeed(`tradepulse:${spec.symbol}:v2`));
    const secondsPerYear = spec.region === "CRYPTO" ? 365 * 24 * 3600 : 252 * 6.5 * 3600;
    const baseTickSigma = spec.annualVol / Math.sqrt(secondsPerYear / SIM_DT_SEC);

    const historyLen = 90;
    let price = spec.basePrice;
    const sessionOpen = roundTo(price, spec.decimals);
    let volMult = 1.0;
    let regime: -1 | 0 | 1 = rng() > 0.55 ? 1 : rng() > 0.35 ? -1 : 0;
    let ticksInRegime = 0;

    const ticks: MarketTick[] = [];
    const startTs = now - historyLen * SIM_DT_SEC * 1000;

    for (let i = 0; i < historyLen; i++) {
      const ts = startTs + i * SIM_DT_SEC * 1000;
      const prev = price;

      ticksInRegime++;
      if (ticksInRegime > 14 + rng() * 24) {
        const r = rng();
        regime = r < 0.38 ? 1 : r < 0.72 ? -1 : 0;
        ticksInRegime = 0;
      }
      volMult = clamp(volMult + 0.08 * (1 - volMult) + 0.09 * sampleNormal(rng), 0.55, 2.0);
      const ret = regime * baseTickSigma * 0.2 + baseTickSigma * volMult * sampleNormal(rng);
      price = Math.max(spec.tickSize * 5, price * Math.exp(clamp(ret, -0.02, 0.02)));
      const roundedPrice = roundTo(price, spec.decimals);
      const halfSpread = Math.max(spec.tickSize * 0.5, roundedPrice * 0.00018);
      const side: 1 | -1 | 0 = roundedPrice > prev ? 1 : roundedPrice < prev ? -1 : 0;

      ticks.push({
        ts,
        price: roundedPrice,
        volume: Math.max(10, Math.round(spec.avgVolumePerSec * SIM_DT_SEC * (0.7 + rng() * 0.8))),
        side,
        bid: roundTo(Math.max(spec.tickSize, roundedPrice - halfSpread), spec.decimals),
        ask: roundTo(roundedPrice + halfSpread, spec.decimals),
      });
    }

    return {
      spec,
      sessionOpen,
      ticks,
      currentVolMult: volMult,
      latentRegime: regime,
      ticksInRegime,
      onlineTraders: spec.baseOnlineTraders,
      lastStepTs: now,
      source: "SIMULATED",
      rng,
    };
  }

  private getOrCreateFallbackState(symbol: string): SeriesState | null {
    this.ensureInit();
    const spec = getInstrument(symbol);
    if (!spec) return null;
    let state = this.states.get(spec.symbol);
    if (!state) {
      state = this.createSeededSeries(spec, Date.now());
      this.states.set(spec.symbol, state);
    }
    return state;
  }

  private advanceFallbackState(state: SeriesState, now: number): void {
    const elapsedMs = now - state.lastStepTs;
    if (elapsedMs < 2000) return;
    const steps = clamp(Math.floor(elapsedMs / 2000), 1, 3);
    const { spec, rng } = state;
    const secondsPerYear = spec.region === "CRYPTO" ? 365 * 24 * 3600 : 252 * 6.5 * 3600;
    const baseTickSigma = spec.annualVol / Math.sqrt(secondsPerYear / SIM_DT_SEC);

    for (let s = 0; s < steps; s++) {
      const prevPrice = state.ticks[state.ticks.length - 1]?.price ?? spec.basePrice;
      const ret = state.latentRegime * baseTickSigma * 0.2 + baseTickSigma * state.currentVolMult * sampleNormal(rng);
      const nextPrice = roundTo(
        Math.max(spec.tickSize * 5, prevPrice * Math.exp(clamp(ret, -0.02, 0.02))),
        spec.decimals
      );
      const halfSpread = Math.max(spec.tickSize * 0.5, nextPrice * 0.00018);
      state.ticks.push({
        ts: now,
        price: nextPrice,
        volume: Math.max(10, Math.round(spec.avgVolumePerSec * SIM_DT_SEC)),
        side: nextPrice > prevPrice ? 1 : nextPrice < prevPrice ? -1 : 0,
        bid: roundTo(Math.max(spec.tickSize, nextPrice - halfSpread), spec.decimals),
        ask: roundTo(nextPrice + halfSpread, spec.decimals),
      });
    }
    if (state.ticks.length > MAX_TICKS) {
      state.ticks.splice(0, state.ticks.length - MAX_TICKS);
    }
    state.lastStepTs = now;
  }

  /**
   * Loads REAL live market quote + chart candles for ANY stock symbol in the world.
   * Runs the full quant math engine directly on those real prices!
   * Falls back honestly to SIMULATED only if the symbol is in our local catalog and
   * live fetch is unavailable.
   */
  async getRoomMarketData(symbol: string, range: ChartRange = "1d"): Promise<RoomMarketPayload | null> {
    this.ensureInit();
    const sym = symbol.trim().toUpperCase();

    // 1. Try REAL live worldwide chart & quote
    const [chartSeries, intradaySeries] = await Promise.all([
      fetchGlobalChart(sym, range),
      range === "1d" ? Promise.resolve(null) : fetchGlobalChart(sym, "1d"),
    ]);

    if (chartSeries) {
      const analysisSeries = intradaySeries ?? chartSeries;
      const spec = getInstrument(sym)
        ? { ...getInstrument(sym)!, name: chartSeries.name, exchange: chartSeries.exchange, currency: chartSeries.currency, currencySymbol: chartSeries.currencySymbol, decimals: chartSeries.decimals }
        : specFromLiveSeries(chartSeries);

      const ticks = chartSeriesToTicks(analysisSeries);
      const snapshot = computeQuantSnapshot({
        spec,
        ticks,
        source: "LIVE",
        sessionOpen: analysisSeries.previousClose > 0 ? analysisSeries.previousClose : analysisSeries.open,
        tracker: this.calibration,
      });

      // Keep accurate live change metrics from exchange meta
      snapshot.price = chartSeries.price;
      snapshot.change = chartSeries.change;
      snapshot.changePct = chartSeries.changePct;
      snapshot.sessionOpen = chartSeries.previousClose;
      snapshot.high = chartSeries.dayHigh;
      snapshot.low = chartSeries.dayLow;

      return {
        spec,
        snapshot,
        chart: chartSeries,
        onlineTraders: spec.baseOnlineTraders,
      };
    }

    // 2. Honest fallback for curated catalog symbols if live endpoint is temporarily unreachable
    const state = this.getOrCreateFallbackState(sym);
    if (!state) return null;
    this.advanceFallbackState(state, Date.now());
    const snapshot = computeQuantSnapshot({
      spec: state.spec,
      ticks: state.ticks,
      source: "SIMULATED",
      sessionOpen: state.sessionOpen,
      tracker: this.calibration,
    });

    const fallbackChart: LiveChartSeries = {
      symbol: state.spec.symbol,
      name: state.spec.name,
      exchange: state.spec.exchange,
      currency: state.spec.currency,
      currencySymbol: state.spec.currencySymbol,
      countryCode: state.spec.countryCode,
      region: state.spec.region,
      price: snapshot.price,
      previousClose: snapshot.sessionOpen,
      open: snapshot.sessionOpen,
      dayHigh: snapshot.high,
      dayLow: snapshot.low,
      change: snapshot.change,
      changePct: snapshot.changePct,
      volume: state.ticks.reduce((s, t) => s + t.volume, 0),
      decimals: state.spec.decimals,
      range,
      points: state.ticks.map((t) => ({ ts: t.ts, price: t.price, volume: t.volume })),
      source: "SIMULATED",
      marketState: "DEMO",
      lastTradeTs: Date.now(),
      isMarketLive: false,
      updatedAt: Date.now(),
    };

    return {
      spec: state.spec,
      snapshot,
      chart: fallbackChart,
      onlineTraders: state.onlineTraders,
    };
  }

  async getSnapshot(symbol: string): Promise<QuantSnapshot | null> {
    const data = await this.getRoomMarketData(symbol, "1d");
    return data?.snapshot ?? null;
  }

  getOnlineCount(symbol: string): number {
    this.ensureInit();
    const s = this.states.get(symbol.toUpperCase());
    if (s) return s.onlineTraders;
    return 64 + (symbol.length * 19) % 180;
  }

  /**
   * Returns trending global rooms hydrated with REAL live prices (cached 12s)
   * with instant fallback to simulated data if offline.
   */
  async getRoomSummariesAsync(): Promise<RoomSummary[]> {
    this.ensureInit();
    const priority = [
      "BTC-USD",
      "ETH-USD",
      "RELIANCE.NS",
      "ETERNAL.NS",
      "NVDA",
      "AAPL",
      "TSLA",
      "SBIN.NS",
      "TCS.NS",
      "005930.KS",
      "MC.PA",
      "MSFT",
    ];
    const featured = priority
      .map((s) => getInstrument(s))
      .filter((s): s is InstrumentSpec => Boolean(s));
    const liveResults = await Promise.all(
      featured.map(async (spec) => {
        const live = await fetchGlobalChart(spec.symbol, "1d");
        if (live) {
          const spark = live.points.slice(-24).map((p) => p.price);
          return {
            spec: { ...spec, exchange: live.exchange, currencySymbol: live.currencySymbol, decimals: live.decimals },
            price: live.price,
            changePct: live.changePct,
            verdict: live.changePct > 0.35 ? "LEAN_BULL" : live.changePct < -0.35 ? "LEAN_BEAR" : "NEUTRAL",
            confidencePct: 55,
            onlineTraders: spec.baseOnlineTraders,
            sparkline: spark.length >= 2 ? spark : [live.previousClose, live.price],
            source: "LIVE" as const,
            expected60sBps: 0,
            probUp60s: live.changePct >= 0 ? 0.53 : 0.47,
          } satisfies RoomSummary;
        }
        const state = this.states.get(spec.symbol)!;
        this.advanceFallbackState(state, Date.now());
        const last = state.ticks[state.ticks.length - 1]?.price ?? spec.basePrice;
        const chgPct = state.sessionOpen > 0 ? ((last - state.sessionOpen) / state.sessionOpen) * 100 : 0;
        return {
          spec,
          price: last,
          changePct: roundTo(chgPct, 2),
          verdict: "NEUTRAL" as const,
          confidencePct: 50,
          onlineTraders: state.onlineTraders,
          sparkline: state.ticks.slice(-24).map((t) => t.price),
          source: "SIMULATED" as const,
          expected60sBps: 0,
          probUp60s: 0.5,
        } satisfies RoomSummary;
      })
    );
    return liveResults;
  }

  getRoomSummaries(): RoomSummary[] {
    this.ensureInit();
    const out: RoomSummary[] = [];
    for (const spec of INSTRUMENTS) {
      const state = this.states.get(spec.symbol);
      if (!state) continue;
      const last = state.ticks[state.ticks.length - 1]?.price ?? spec.basePrice;
      const chgPct = state.sessionOpen > 0 ? ((last - state.sessionOpen) / state.sessionOpen) * 100 : 0;
      out.push({
        spec,
        price: last,
        changePct: roundTo(chgPct, 2),
        verdict: "NEUTRAL",
        confidencePct: 50,
        onlineTraders: state.onlineTraders,
        sparkline: state.ticks.slice(-24).map((t) => t.price),
        source: "SIMULATED",
        expected60sBps: 0,
        probUp60s: 0.5,
      });
    }
    return out;
  }
}

const globalForFeed = globalThis as unknown as { __tradePulseFeed?: MarketFeedEngine };
export const marketFeed = globalForFeed.__tradePulseFeed ?? new MarketFeedEngine();
if (process.env.NODE_ENV !== "production") {
  globalForFeed.__tradePulseFeed = marketFeed;
}
