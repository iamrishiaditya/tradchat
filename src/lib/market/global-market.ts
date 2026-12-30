import type { DataSourceMode, InstrumentSpec, MarketRegion, MarketTick } from "../core/types";
import { roundTo } from "../quant/math-utils";

export type ChartRange = "1d" | "5d" | "1mo" | "6mo" | "1y";

export interface GlobalSearchResult {
  symbol: string;
  displaySymbol: string;
  name: string;
  exchange: string;
  quoteType: string;
  region: MarketRegion;
  countryCode: string;
}

export interface LiveChartSeries {
  symbol: string;
  name: string;
  exchange: string;
  currency: string;
  currencySymbol: string;
  countryCode: string;
  region: MarketRegion;
  price: number;
  previousClose: number;
  open: number;
  dayHigh: number;
  dayLow: number;
  change: number;
  changePct: number;
  volume: number;
  decimals: number;
  range: ChartRange;
  points: { ts: number; price: number; volume: number }[];
  source: DataSourceMode;
  marketState: string;
  lastTradeTs: number;
  isMarketLive: boolean;
  updatedAt: number;
}

export interface FastLiveQuote {
  symbol: string;
  price: number;
  previousClose: number;
  change: number;
  changePct: number;
  lastTradeTs: number;
  isMarketLive: boolean;
  source: DataSourceMode;
  feedName: "BINANCE" | "YAHOO" | "DEMO";
}

const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: "$",
  INR: "₹",
  EUR: "€",
  GBP: "£",
  GBp: "p",
  JPY: "¥",
  KRW: "₩",
  HKD: "HK$",
  CNY: "¥",
  CAD: "C$",
  AUD: "A$",
  CHF: "CHF ",
  SGD: "S$",
  BRL: "R$",
  TWD: "NT$",
  MXN: "MX$",
  ZAR: "R",
  SEK: "kr",
  NOK: "kr",
  DKK: "kr",
  PLN: "zł",
  TRY: "₺",
  SAR: "SAR ",
  AED: "AED ",
};

export function currencySymbolFor(currency: string): string {
  return CURRENCY_SYMBOLS[currency] ?? `${currency} `;
}

export function inferRegionFromSymbol(symbol: string, exchange = ""): {
  region: MarketRegion;
  countryCode: string;
} {
  const s = symbol.toUpperCase();
  const e = exchange.toUpperCase();

  if (s.endsWith("-USD") || s.endsWith("-USDT") || e.includes("CCC") || e.includes("CRYPTO")) {
    return { region: "CRYPTO", countryCode: "WW" };
  }
  if (s.endsWith(".NS") || s.endsWith(".BO") || e.includes("NSE") || e.includes("BSE") || e.includes("BOMBAY")) {
    return { region: "IN", countryCode: "IN" };
  }
  if (s.endsWith(".L") || s.endsWith(".IL") || e.includes("LONDON") || e.includes("LSE")) {
    return { region: "UK", countryCode: "GB" };
  }
  if (s.endsWith(".T") || e.includes("TOKYO") || e.includes("TSE")) {
    return { region: "JP", countryCode: "JP" };
  }
  if (
    s.endsWith(".DE") ||
    s.endsWith(".PA") ||
    s.endsWith(".AS") ||
    s.endsWith(".MI") ||
    s.endsWith(".MC") ||
    s.endsWith(".SW") ||
    s.endsWith(".BR") ||
    s.endsWith(".ST") ||
    s.endsWith(".HE") ||
    s.endsWith(".CO") ||
    s.endsWith(".OL") ||
    s.endsWith(".VI") ||
    e.includes("XETRA") ||
    e.includes("PARIS") ||
    e.includes("EURONEXT") ||
    e.includes("FRANKFURT") ||
    e.includes("MILAN") ||
    e.includes("MADRID") ||
    e.includes("SWISS")
  ) {
    const cc = s.endsWith(".PA")
      ? "FR"
      : s.endsWith(".DE")
        ? "DE"
        : s.endsWith(".AS")
          ? "NL"
          : s.endsWith(".SW")
            ? "CH"
            : s.endsWith(".MI")
              ? "IT"
              : s.endsWith(".MC")
                ? "ES"
                : "EU";
    return { region: "EU", countryCode: cc };
  }
  if (s.endsWith(".KS") || s.endsWith(".KQ")) return { region: "JP", countryCode: "KR" };
  if (s.endsWith(".HK")) return { region: "JP", countryCode: "HK" };
  if (s.endsWith(".SS") || s.endsWith(".SZ")) return { region: "JP", countryCode: "CN" };
  if (s.endsWith(".TW")) return { region: "JP", countryCode: "TW" };
  if (s.endsWith(".SI")) return { region: "JP", countryCode: "SG" };
  if (s.endsWith(".AX")) return { region: "UK", countryCode: "AU" };
  if (s.endsWith(".TO") || s.endsWith(".V")) return { region: "US", countryCode: "CA" };
  if (s.endsWith(".SA")) return { region: "US", countryCode: "BR" };
  return { region: "US", countryCode: "US" };
}

export function cleanDisplaySymbol(symbol: string): string {
  const s = symbol.toUpperCase();
  if (s.endsWith("-USD")) return s.slice(0, -4);
  const dot = s.indexOf(".");
  if (dot > 0) return s.slice(0, dot);
  return s;
}

export function decimalsForPrice(price: number, currency: string): number {
  if (currency === "JPY" || currency === "KRW") return 0;
  if (price >= 1000) return 2;
  if (price >= 1) return 2;
  if (price >= 0.05) return 3;
  return 4;
}

// Respectful short-TTL in-memory caches so global search & charts stay instant
const searchCache = new Map<string, { ts: number; results: GlobalSearchResult[] }>();
const chartCache = new Map<string, { ts: number; data: LiveChartSeries }>();

const SEARCH_TTL_MS = 60_000;
const CHART_TTL_MS: Record<ChartRange, number> = {
  "1d": 2_000,
  "5d": 30_000,
  "1mo": 120_000,
  "6mo": 300_000,
  "1y": 600_000,
};

const RANGE_INTERVAL: Record<ChartRange, string> = {
  "1d": "1m",
  "5d": "15m",
  "1mo": "1d",
  "6mo": "1d",
  "1y": "1wk",
};

const USER_AGENT = "Mozilla/5.0 (compatible; TradePulse/1.0)";

/**
 * Searches real equities, ETFs, indices, crypto, and FX across ALL exchanges
 * worldwide via Yahoo Finance's public search endpoint.
 */
export async function searchGlobalStocks(query: string): Promise<GlobalSearchResult[]> {
  const trimmed = query.trim();
  if (!trimmed || trimmed.length > 60) return [];

  const cacheKey = trimmed.toLowerCase();
  const cached = searchCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < SEARCH_TTL_MS) {
    return cached.results;
  }

  // Handle common renamed query hints cleanly
  const normalizedQuery =
    cacheKey === "zomato" ? "eternal" : trimmed;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3500);
    const url = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(normalizedQuery)}&quotesCount=14&newsCount=0&listsCount=0`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);

    if (!res.ok) return [];
    const json = (await res.json()) as {
      quotes?: {
        symbol?: string;
        shortname?: string;
        longname?: string;
        exchDisp?: string;
        exchange?: string;
        quoteType?: string;
      }[];
    };

    const allowedTypes = new Set(["EQUITY", "ETF", "CRYPTOCURRENCY", "INDEX", "CURRENCY", "MUTUALFUND"]);
    const results: GlobalSearchResult[] = [];
    for (const q of json.quotes ?? []) {
      const sym = q.symbol?.trim();
      if (!sym) continue;
      if (q.quoteType && !allowedTypes.has(q.quoteType)) continue;
      const exch = q.exchDisp || q.exchange || "GLOBAL";
      const { region, countryCode } = inferRegionFromSymbol(sym, exch);
      results.push({
        symbol: sym.toUpperCase(),
        displaySymbol: cleanDisplaySymbol(sym),
        name: q.longname || q.shortname || sym,
        exchange: exch,
        quoteType: q.quoteType || "EQUITY",
        region,
        countryCode,
      });
      if (results.length >= 12) break;
    }

    searchCache.set(cacheKey, { ts: Date.now(), results });
    if (searchCache.size > 300) {
      const firstKey = searchCache.keys().next().value;
      if (firstKey) searchCache.delete(firstKey);
    }
    return results;
  } catch {
    return [];
  }
}

/**
 * Fetches REAL live quote + OHLC candle history for ANY global ticker symbol.
 */
export async function fetchGlobalChart(
  symbol: string,
  range: ChartRange = "1d"
): Promise<LiveChartSeries | null> {
  const sym = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,20}$/.test(sym)) return null;

  const cacheKey = `${sym}:${range}`;
  const cached = chartCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < CHART_TTL_MS[range]) {
    return cached.data;
  }

  const interval = RANGE_INTERVAL[range];
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(sym)}?range=${range}&interval=${interval}&includePrePost=false`;
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT },
      signal: controller.signal,
      cache: "no-store",
    });
    clearTimeout(timer);
    if (!res.ok) return null;

    const json = (await res.json()) as {
      chart?: {
        result?: {
          meta?: {
            symbol?: string;
            shortName?: string;
            longName?: string;
            currency?: string;
            exchangeName?: string;
            fullExchangeName?: string;
            regularMarketPrice?: number;
            chartPreviousClose?: number;
            previousClose?: number;
            regularMarketDayHigh?: number;
            regularMarketDayLow?: number;
            regularMarketVolume?: number;
            regularMarketTime?: number;
            marketState?: string;
          };
          timestamp?: number[];
          indicators?: {
            quote?: {
              close?: (number | null)[];
              open?: (number | null)[];
              volume?: (number | null)[];
            }[];
          };
        }[];
      };
    };

    const result = json.chart?.result?.[0];
    const meta = result?.meta;
    if (!meta || typeof meta.regularMarketPrice !== "number" || !Number.isFinite(meta.regularMarketPrice)) {
      return null;
    }

    const currency = meta.currency || "USD";
    const price = meta.regularMarketPrice;
    const decimals = decimalsForPrice(price, currency);
    const exchange = meta.fullExchangeName || meta.exchangeName || "GLOBAL";
    const { region, countryCode } = inferRegionFromSymbol(sym, exchange);

    const timestamps = result.timestamp ?? [];
    const quote = result.indicators?.quote?.[0];
    const closes = quote?.close ?? [];
    const opens = quote?.open ?? [];
    const volumes = quote?.volume ?? [];

    const points: { ts: number; price: number; volume: number }[] = [];
    for (let i = 0; i < timestamps.length; i++) {
      const tsSec = timestamps[i];
      const closeVal = closes[i];
      if (typeof tsSec === "number" && typeof closeVal === "number" && Number.isFinite(closeVal) && closeVal > 0) {
        points.push({
          ts: tsSec * 1000,
          price: roundTo(closeVal, decimals),
          volume: Math.max(0, typeof volumes[i] === "number" ? (volumes[i] ?? 0) : 0),
        });
      }
    }

    // Ensure the latest live market price appears at the tip
    if (points.length === 0 || Math.abs((points[points.length - 1]?.price ?? 0) - price) > 1e-6) {
      points.push({
        ts: Date.now(),
        price: roundTo(price, decimals),
        volume: Math.max(0, meta.regularMarketVolume ?? 0),
      });
    }

    const firstOpen = opens.find((v) => typeof v === "number" && v > 0) ?? points[0]?.price ?? price;
    const prevClose = meta.chartPreviousClose ?? meta.previousClose ?? firstOpen;
    const change = price - prevClose;
    const changePct = prevClose > 0 ? (change / prevClose) * 100 : 0;

    let dayHigh = meta.regularMarketDayHigh ?? price;
    let dayLow = meta.regularMarketDayLow ?? price;
    if (range !== "1d" && points.length > 0) {
      dayHigh = Math.max(...points.map((p) => p.price));
      dayLow = Math.min(...points.map((p) => p.price));
    }

    const lastTradeTs =
      typeof meta.regularMarketTime === "number" && meta.regularMarketTime > 0
        ? meta.regularMarketTime * 1000
        : points[points.length - 1]?.ts ?? Date.now();
    const isMarketLive =
      region === "CRYPTO" || Date.now() - lastTradeTs < 10 * 60_000;

    const series: LiveChartSeries = {
      symbol: sym,
      name: meta.longName || meta.shortName || sym,
      exchange,
      currency,
      currencySymbol: currencySymbolFor(currency),
      countryCode,
      region,
      price: roundTo(price, decimals),
      previousClose: roundTo(prevClose, decimals),
      open: roundTo(firstOpen, decimals),
      dayHigh: roundTo(dayHigh, decimals),
      dayLow: roundTo(dayLow, decimals),
      change: roundTo(change, decimals),
      changePct: roundTo(changePct, 2),
      volume: Math.max(0, meta.regularMarketVolume ?? 0),
      decimals,
      range,
      points,
      source: "LIVE",
      marketState: isMarketLive ? "LIVE" : "CLOSED",
      lastTradeTs,
      isMarketLive,
      updatedAt: Date.now(),
    };

    chartCache.set(cacheKey, { ts: Date.now(), data: series });
    if (chartCache.size > 250) {
      const firstKey = chartCache.keys().next().value;
      if (firstKey) chartCache.delete(firstKey);
    }
    return series;
  } catch {
    return null;
  }
}

/** Converts live chart series into MarketTick[] so our real quant math engine runs on REAL prices! */
export function chartSeriesToTicks(series: LiveChartSeries): MarketTick[] {
  const halfSpreadPct = series.region === "CRYPTO" ? 0.0003 : 0.00018;
  return series.points.map((pt, i) => {
    const prev = i > 0 ? (series.points[i - 1]?.price ?? pt.price) : pt.price;
    const side: 1 | -1 | 0 = pt.price > prev ? 1 : pt.price < prev ? -1 : 0;
    const halfSpread = pt.price * halfSpreadPct;
    return {
      ts: pt.ts,
      price: pt.price,
      volume: pt.volume > 0 ? pt.volume : 1000,
      side,
      bid: roundTo(Math.max(0.0001, pt.price - halfSpread), series.decimals),
      ask: roundTo(pt.price + halfSpread, series.decimals),
    };
  });
}

/** Builds a clean InstrumentSpec dynamically for ANY stock in the world. */
export function specFromLiveSeries(series: LiveChartSeries): InstrumentSpec {
  const tickSize =
    series.decimals === 0 ? 1 : series.decimals === 3 ? 0.005 : series.decimals === 4 ? 0.0005 : 0.01;
  return {
    symbol: series.symbol,
    displaySymbol: cleanDisplaySymbol(series.symbol),
    name: series.name,
    region: series.region,
    exchange: series.exchange,
    countryCode: series.countryCode,
    currency: series.currency,
    currencySymbol: series.currencySymbol,
    sector: series.region === "CRYPTO" ? "Crypto" : `${series.exchange}`,
    basePrice: series.price,
    annualVol: series.region === "CRYPTO" ? 0.62 : 0.28,
    tickSize,
    decimals: series.decimals,
    avgVolumePerSec: 1200,
    driftAnnual: 0.06,
    baseOnlineTraders: 85 + (series.symbol.length * 17) % 240,
    description: `${series.name} traded on ${series.exchange} (${series.currency}).`,
  };
}

const fastQuoteCache = new Map<string, { ts: number; data: FastLiveQuote }>();

/**
 * Fetches an ultra-fresh live spot quote:
 * - For `*-USD` crypto: hits Binance public spot ticker (real sub-second trades 24/7!)
 * - For all global equities/indices/FX: hits Yahoo 1m chart meta (real ticks while exchange is open)
 */
export async function fetchFastLiveQuote(
  symbol: string,
  knownPrevClose?: number
): Promise<FastLiveQuote | null> {
  const sym = symbol.trim().toUpperCase();
  if (!/^[A-Z0-9.\-^=]{1,20}$/.test(sym)) return null;

  const cached = fastQuoteCache.get(sym);
  if (cached && Date.now() - cached.ts < 1200) {
    return cached.data;
  }

  // 1. Sub-second real-time spot feed for crypto via Binance public API
  if (sym.endsWith("-USD")) {
    const base = sym.slice(0, -4).replace(/[^A-Z0-9]/g, "");
    if (base) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 2200);
        const res = await fetch(
          `https://api.binance.com/api/v3/ticker/24hr?symbol=${encodeURIComponent(base)}USDT`,
          { signal: controller.signal, cache: "no-store" }
        );
        clearTimeout(timer);
        if (res.ok) {
          const j = (await res.json()) as {
            lastPrice?: string;
            prevClosePrice?: string;
            priceChange?: string;
            priceChangePercent?: string;
            closeTime?: number;
          };
          const price = Number(j.lastPrice);
          const prev = knownPrevClose && knownPrevClose > 0 ? knownPrevClose : Number(j.prevClosePrice);
          if (Number.isFinite(price) && price > 0) {
            const decimals = decimalsForPrice(price, "USD");
            const safePrev = Number.isFinite(prev) && prev > 0 ? prev : price;
            const change = price - safePrev;
            const changePct = safePrev > 0 ? (change / safePrev) * 100 : 0;
            const quote: FastLiveQuote = {
              symbol: sym,
              price: roundTo(price, decimals),
              previousClose: roundTo(safePrev, decimals),
              change: roundTo(change, decimals),
              changePct: roundTo(changePct, 2),
              lastTradeTs: typeof j.closeTime === "number" ? j.closeTime : Date.now(),
              isMarketLive: true,
              source: "LIVE",
              feedName: "BINANCE",
            };
            fastQuoteCache.set(sym, { ts: Date.now(), data: quote });
            return quote;
          }
        }
      } catch {
        // Fall through cleanly to Yahoo 1m
      }
    }
  }

  // 2. Real global stock/index/FX 1m quote via Yahoo Finance
  const series = await fetchGlobalChart(sym, "1d");
  if (!series) return null;
  const quote: FastLiveQuote = {
    symbol: sym,
    price: series.price,
    previousClose: knownPrevClose && knownPrevClose > 0 ? knownPrevClose : series.previousClose,
    change: series.change,
    changePct: series.changePct,
    lastTradeTs: series.lastTradeTs,
    isMarketLive: series.isMarketLive,
    source: "LIVE",
    feedName: "YAHOO",
  };
  fastQuoteCache.set(sym, { ts: Date.now(), data: quote });
  return quote;
}
