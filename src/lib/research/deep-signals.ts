import type { InstrumentSpec, QuantSnapshot } from "../core/types";
import { fetchGlobalChart, type LiveChartSeries } from "../market/global-market";
import { clamp, emaSeries, roundTo } from "../quant/math-utils";

export interface NewsItem {
  id: string;
  title: string;
  publisher: string;
  link: string;
  publishedAt: number;
  sentimentScore: number; // -1..+1
  sentimentLabel: "POSITIVE" | "NEGATIVE" | "NEUTRAL";
  emoji: "🟢" | "🔴" | "⚪";
  matchedKeywords: string[];
}

export interface ResearchFactor {
  id: "news" | "orderbook" | "macro" | "trend" | "momentum" | "regime";
  label: string;
  emoji: string;
  statusEmoji: "🟢" | "🔴" | "⚪";
  score: number; // -1..+1
  direction: "UP" | "DOWN" | "NEUTRAL";
  summary: string;
  detail: string;
  weight: number;
}

export interface OrderBookDepth {
  source: "BINANCE_L2" | "VOLUME_FLOW";
  bidVol: number;
  askVol: number;
  imbalance: number; // -1..+1
  spreadBps: number;
  bidWallRatio: number;
}

export interface MacroContext {
  benchmarkSymbol: string;
  benchmarkName: string;
  changePct: number;
  price: number;
  vixLevel?: number;
}

export interface DeepResearchBundle {
  symbol: string;
  generatedAt: number;
  news: NewsItem[];
  newsSentiment: number; // -1..+1 recency-weighted
  orderBook: OrderBookDepth;
  macro: MacroContext | null;
  factors: ResearchFactor[];
  compositeScore: number; // -100..+100
  alignedBullCount: number;
  alignedBearCount: number;
  totalActiveFactors: number;
  convictionLabel: "HIGH CONVICTION" | "MODERATE EDGE" | "MIXED / WAIT";
  headlineReason: string;
  newsSourceCount: number;
}

const BULL_WORDS: Record<string, number> = {
  surge: 1.3, surges: 1.3, surged: 1.3, rally: 1.25, rallies: 1.25, rallied: 1.25,
  soar: 1.4, soars: 1.4, breakout: 1.2, beat: 1.1, beats: 1.1, upgrade: 1.25,
  upgraded: 1.25, bullish: 1.3, upside: 1.15, gain: 0.9, gains: 0.9, jump: 1.0,
  jumps: 1.0, record: 0.9, approval: 1.2, approved: 1.2, adopt: 0.85, adoption: 1.0,
  inflow: 1.1, inflows: 1.1, buy: 0.75, growth: 0.85, profit: 0.9, profits: 0.9,
  strong: 0.85, boost: 0.95, boosts: 0.95, climb: 0.9, climbs: 0.9, rise: 0.75,
  rises: 0.75, expand: 0.8, expansion: 0.85, target: 0.5, outperform: 1.15,
  recover: 0.9, recovery: 0.95, milestone: 0.8, partnership: 0.9, settle: 0.5,
  settles: 0.5, accumulate: 1.0, accumulation: 1.0, rebound: 1.0,
};

const BEAR_WORDS: Record<string, number> = {
  crash: 1.5, crashes: 1.5, plunge: 1.4, plunges: 1.4, slump: 1.2, slumps: 1.2,
  drop: 1.0, drops: 1.0, fall: 0.85, falls: 0.85, decline: 0.9, declines: 0.9,
  miss: 1.2, misses: 1.2, missed: 1.2, downgrade: 1.3, downgraded: 1.3,
  bearish: 1.3, downside: 1.15, selloff: 1.35, dump: 1.25, outflow: 1.1,
  outflows: 1.1, lawsuit: 1.2, probe: 1.15, investigation: 1.2, ban: 1.3,
  bans: 1.3, tariff: 1.05, tariffs: 1.05, hack: 1.4, hacked: 1.4, fraud: 1.5,
  loss: 1.0, losses: 1.0, weak: 0.85, cut: 0.85, cuts: 0.85, warning: 1.1,
  risk: 0.6, fear: 0.9, liquidation: 1.25, liquidations: 1.25,
  underperform: 1.1, delay: 0.8, delayed: 0.8, layoff: 0.95, layoffs: 0.95,
  restriction: 1.0, restrictions: 1.0, fine: 0.9, penalty: 1.0, default: 1.35,
  debt: 0.55, inflation: 0.5, crackdown: 1.3,
};

const NEGATIONS = new Set(["not", "no", "never", "neither", "nor", "without", "fails", "failed", "denies", "denied", "unlike"]);

/** Financial lexicon sentiment scorer with negation window handling. */
export function scoreHeadlineSentiment(title: string): {
  score: number;
  label: NewsItem["sentimentLabel"];
  emoji: NewsItem["emoji"];
  matched: string[];
} {
  const tokens = title
    .toLowerCase()
    .replace(/[^a-z0-9%+\- ]/g, " ")
    .split(/\s+/)
    .filter(Boolean);

  let raw = 0;
  const matched: string[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const w = tokens[i]!;
    const bullW = BULL_WORDS[w];
    const bearW = BEAR_WORDS[w];
    if (!bullW && !bearW) continue;

    // Look back 2 tokens for simple negation flip
    const negated =
      (i >= 1 && NEGATIONS.has(tokens[i - 1]!)) ||
      (i >= 2 && NEGATIONS.has(tokens[i - 2]!));
    const sign = negated ? -0.75 : 1;

    if (bullW) {
      raw += bullW * sign;
      matched.push(negated ? `not ${w}` : w);
    } else if (bearW) {
      raw -= bearW * sign;
      matched.push(negated ? `not ${w}` : w);
    }
  }

  // Smooth squash into [-1, +1]
  const score = clamp(Math.tanh(raw * 0.75), -1, 1);
  if (score >= 0.16) return { score, label: "POSITIVE", emoji: "🟢", matched: matched.slice(0, 4) };
  if (score <= -0.16) return { score, label: "NEGATIVE", emoji: "🔴", matched: matched.slice(0, 4) };
  return { score, label: "NEUTRAL", emoji: "⚪", matched: matched.slice(0, 4) };
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&nbsp;/g, " ");
}

const researchCache = new Map<string, { ts: number; data: { news: NewsItem[]; macro: MacroContext | null } }>();
const RESEARCH_TTL_MS = 90_000; // 90s cache respects public RSS/news limits cleanly
const obCache = new Map<string, { ts: number; data: OrderBookDepth }>();

async function fetchYahooNews(symbol: string): Promise<NewsItem[]> {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const res = await fetch(
      `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(symbol)}&quotesCount=0&newsCount=10`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: controller.signal, cache: "no-store" }
    );
    clearTimeout(timer);
    if (!res.ok) return [];
    const j = (await res.json()) as {
      news?: {
        uuid?: string;
        title?: string;
        publisher?: string;
        link?: string;
        providerPublishTime?: number;
      }[];
    };
    const out: NewsItem[] = [];
    for (const n of j.news ?? []) {
      const title = n.title?.trim();
      if (!title) continue;
      const sent = scoreHeadlineSentiment(title);
      out.push({
        id: n.uuid || `y_${title.slice(0, 24)}`,
        title,
        publisher: n.publisher || "Market News",
        link: n.link || "#",
        publishedAt: typeof n.providerPublishTime === "number" ? n.providerPublishTime * 1000 : Date.now(),
        sentimentScore: roundTo(sent.score, 2),
        sentimentLabel: sent.label,
        emoji: sent.emoji,
        matchedKeywords: sent.matched,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchGoogleNewsRss(spec: InstrumentSpec): Promise<NewsItem[]> {
  try {
    const query =
      spec.region === "CRYPTO"
        ? `${spec.name.replace("Spot Index", "").trim()} crypto price`
        : `${spec.name.replace(/Limited|Ltd\.?|Inc\.?|Corporation|Corp\.?|SE|N\.V\.|plc/gi, "").trim()} stock`;
    const hl = spec.region === "IN" ? "en-IN&gl=IN&ceid=IN:en" : "en-US&gl=US&ceid=US:en";
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3200);
    const res = await fetch(
      `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=${hl}`,
      { headers: { "User-Agent": "Mozilla/5.0" }, signal: controller.signal, cache: "no-store" }
    );
    clearTimeout(timer);
    if (!res.ok) return [];
    const xml = await res.text();
    const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].slice(0, 10);
    const out: NewsItem[] = [];
    for (const match of items) {
      const block = match[1] ?? "";
      const rawTitle =
        block.match(/<title><!\[CDATA\[([\s\S]*?)\]\]><\/title>/)?.[1] ??
        block.match(/<title>([\s\S]*?)<\/title>/)?.[1] ??
        "";
      const link = block.match(/<link>([\s\S]*?)<\/link>/)?.[1]?.trim() ?? "#";
      const pubDateStr = block.match(/<pubDate>([\s\S]*?)<\/pubDate>/)?.[1]?.trim() ?? "";
      const source =
        block.match(/<source[^>]*>([\s\S]*?)<\/source>/)?.[1]?.trim() ?? "Google News";
      const cleanTitle = decodeHtmlEntities(rawTitle).replace(/\s+-\s+[^-]+$/, "").trim();
      if (!cleanTitle) continue;
      const parsedDate = Date.parse(pubDateStr);
      const sent = scoreHeadlineSentiment(cleanTitle);
      out.push({
        id: `gn_${cleanTitle.slice(0, 28).replace(/\W+/g, "_")}`,
        title: cleanTitle,
        publisher: decodeHtmlEntities(source),
        link,
        publishedAt: Number.isFinite(parsedDate) ? parsedDate : Date.now(),
        sentimentScore: roundTo(sent.score, 2),
        sentimentLabel: sent.label,
        emoji: sent.emoji,
        matchedKeywords: sent.matched,
      });
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchMacroContext(spec: InstrumentSpec): Promise<MacroContext | null> {
  const bench =
    spec.region === "CRYPTO"
      ? spec.symbol === "ETH-USD"
        ? { symbol: "BTC-USD", name: "Bitcoin" }
        : { symbol: "ETH-USD", name: "Ethereum" }
      : spec.region === "IN"
        ? { symbol: "^NSEI", name: "Nifty 50" }
        : spec.region === "UK"
          ? { symbol: "^FTSE", name: "FTSE 100" }
          : spec.region === "EU"
            ? { symbol: "^GDAXI", name: "DAX" }
            : spec.countryCode === "KR"
              ? { symbol: "^KS11", name: "KOSPI" }
              : spec.region === "JP"
                ? { symbol: "^N225", name: "Nikkei 225" }
                : { symbol: "^GSPC", name: "S&P 500" };

  try {
    const [bData, vixData] = await Promise.all([
      fetchGlobalChart(bench.symbol, "1d"),
      spec.region === "US" ? fetchGlobalChart("^VIX", "1d") : Promise.resolve(null),
    ]);
    if (!bData) return null;
    return {
      benchmarkSymbol: bench.symbol,
      benchmarkName: bench.name,
      changePct: bData.changePct,
      price: bData.price,
      vixLevel: vixData?.price,
    };
  } catch {
    return null;
  }
}

/** Real Binance L2 order book depth for crypto; honest volume-flow proxy for equities. */
async function fetchOrderBook(spec: InstrumentSpec, snapshot: QuantSnapshot): Promise<OrderBookDepth> {
  if (spec.symbol.endsWith("-USD")) {
    const cached = obCache.get(spec.symbol);
    if (cached && Date.now() - cached.ts < 3000) return cached.data;

    const base = spec.symbol.slice(0, -4).replace(/[^A-Z0-9]/g, "");
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 2000);
      const res = await fetch(
        `https://api.binance.com/api/v3/depth?symbol=${encodeURIComponent(base)}USDT&limit=20`,
        { signal: controller.signal, cache: "no-store" }
      );
      clearTimeout(timer);
      if (res.ok) {
        const j = (await res.json()) as {
          bids?: [string, string][];
          asks?: [string, string][];
        };
        const bidVol = (j.bids ?? []).reduce((s, b) => s + Number(b[1] || 0), 0);
        const askVol = (j.asks ?? []).reduce((s, a) => s + Number(a[1] || 0), 0);
        const bestBid = Number(j.bids?.[0]?.[0] ?? snapshot.price);
        const bestAsk = Number(j.asks?.[0]?.[0] ?? snapshot.price);
        const mid = (bestBid + bestAsk) / 2 || snapshot.price;
        const spreadBps = mid > 0 ? ((bestAsk - bestBid) / mid) * 10000 : 1;
        const total = Math.max(1e-9, bidVol + askVol);
        const imbalance = clamp((bidVol - askVol) / total, -1, 1);
        const data: OrderBookDepth = {
          source: "BINANCE_L2",
          bidVol: roundTo(bidVol, 2),
          askVol: roundTo(askVol, 2),
          imbalance: roundTo(imbalance, 3),
          spreadBps: roundTo(Math.max(0.1, spreadBps), 2),
          bidWallRatio: roundTo(askVol > 0 ? bidVol / askVol : 1, 2),
        };
        obCache.set(spec.symbol, { ts: Date.now(), data });
        return data;
      }
    } catch {
      // Fallback cleanly to intraday tick flow
    }
  }

  return {
    source: "VOLUME_FLOW",
    bidVol: 0,
    askVol: 0,
    imbalance: roundTo(snapshot.indicators.orderFlowImbalance, 3),
    spreadBps: roundTo(snapshot.spreadBps, 2),
    bidWallRatio: roundTo(
      (1 + snapshot.indicators.orderFlowImbalance) /
        Math.max(0.1, 1 - snapshot.indicators.orderFlowImbalance),
      2
    ),
  };
}

/**
 * Combines 6 independent live real-world research factors into a transparent,
 * honestly calibrated Deep Research Bundle (News + Order Book + Macro +
 * Multi-TF Trend + Momentum + Regime).
 */
export async function runDeepResearch(
  spec: InstrumentSpec,
  snapshot: QuantSnapshot,
  monthlySeries: LiveChartSeries | null
): Promise<DeepResearchBundle> {
  const cached = researchCache.get(spec.symbol);
  let news: NewsItem[];
  let macro: MacroContext | null;

  if (cached && Date.now() - cached.ts < RESEARCH_TTL_MS) {
    news = cached.data.news;
    macro = cached.data.macro;
  } else {
    const [yNews, gNews, mCtx] = await Promise.all([
      fetchYahooNews(spec.symbol),
      fetchGoogleNewsRss(spec),
      fetchMacroContext(spec),
    ]);
    // Deduplicate by normalized title prefix
    const seen = new Set<string>();
    const merged: NewsItem[] = [];
    for (const item of [...yNews, ...gNews]) {
      const key = item.title.toLowerCase().slice(0, 40);
      if (seen.has(key)) continue;
      seen.add(key);
      merged.push(item);
    }
    news = merged.sort((a, b) => b.publishedAt - a.publishedAt).slice(0, 10);
    macro = mCtx;
    researchCache.set(spec.symbol, { ts: Date.now(), data: { news, macro } });
  }

  const orderBook = await fetchOrderBook(spec, snapshot);

  // 1. Recency-weighted News Sentiment (half-life ~18 hours)
  let newsWeightedSum = 0;
  let newsWeightTotal = 0;
  const now = Date.now();
  for (const n of news) {
    const ageHours = Math.max(0, (now - n.publishedAt) / 3_600_000);
    const w = Math.exp(-ageHours / 18);
    newsWeightedSum += n.sentimentScore * w;
    newsWeightTotal += w;
  }
  const newsSentiment = newsWeightTotal > 0 ? clamp(newsWeightedSum / newsWeightTotal, -1, 1) : 0;
  const posCount = news.filter((n) => n.sentimentLabel === "POSITIVE").length;
  const negCount = news.filter((n) => n.sentimentLabel === "NEGATIVE").length;

  // 2. Multi-Timeframe Trend Alignment (intraday Kalman + 1mo daily EMA cross)
  const intradayScore = clamp(snapshot.kalman.trendTStat / 2.2, -1, 1);
  let dailyTrendScore = 0;
  let dailySlopeLabel = "Flat daily";
  if (monthlySeries && monthlySeries.points.length >= 10) {
    const dp = monthlySeries.points.map((p) => p.price);
    const ema5 = emaSeries(dp, 5);
    const ema15 = emaSeries(dp, 15);
    const last5 = ema5[ema5.length - 1] ?? dp[dp.length - 1]!;
    const last15 = ema15[ema15.length - 1] ?? dp[dp.length - 1]!;
    const spreadPct = last15 > 0 ? ((last5 - last15) / last15) * 100 : 0;
    dailyTrendScore = clamp(spreadPct / 3.5, -1, 1);
    dailySlopeLabel = spreadPct >= 0.4 ? `Daily +${spreadPct.toFixed(1)}%` : spreadPct <= -0.4 ? `Daily ${spreadPct.toFixed(1)}%` : "Flat daily";
  }
  const trendScore = clamp(0.45 * intradayScore + 0.55 * dailyTrendScore, -1, 1);

  // 3. Macro / Benchmark Context
  const macroScore = macro ? clamp(macro.changePct / 1.8, -1, 1) : 0;

  // 4. Order Book / Volume Flow
  const obScore = clamp(orderBook.imbalance * 1.45, -1, 1);

  // 5. Momentum (RSI + MACD slope)
  const rsiNorm = clamp((snapshot.indicators.rsi14 - 50) / 28, -1, 1);
  const macdNorm = clamp(snapshot.indicators.macdHistSlope / Math.max(1e-6, snapshot.price * 0.0008), -1, 1);
  const momentumScore = clamp(0.6 * rsiNorm + 0.4 * macdNorm, -1, 1);

  // 6. Regime / Volatility Stability (Markov bull-bear posterior)
  const regimeScore = clamp(snapshot.markov.bullProb - snapshot.markov.bearProb, -1, 1);

  const mkDir = (s: number): ResearchFactor["direction"] =>
    s >= 0.16 ? "UP" : s <= -0.16 ? "DOWN" : "NEUTRAL";
  const mkDot = (d: ResearchFactor["direction"]): "🟢" | "🔴" | "⚪" =>
    d === "UP" ? "🟢" : d === "DOWN" ? "🔴" : "⚪";

  const factors: ResearchFactor[] = [
    {
      id: "news",
      label: "Live News",
      emoji: "📰",
      statusEmoji: mkDot(mkDir(newsSentiment)),
      score: roundTo(newsSentiment, 2),
      direction: mkDir(newsSentiment),
      summary: news.length > 0 ? `${posCount} pos · ${negCount} neg` : "No fresh news",
      detail: news.length > 0 ? `Analyzed ${news.length} live headlines (recency-weighted)` : "Waiting for headlines",
      weight: news.length > 0 ? 0.24 : 0.05,
    },
    {
      id: "orderbook",
      label: orderBook.source === "BINANCE_L2" ? "Order Book" : "Buy/Sell Flow",
      emoji: "📊",
      statusEmoji: mkDot(mkDir(obScore)),
      score: roundTo(obScore, 2),
      direction: mkDir(obScore),
      summary:
        orderBook.source === "BINANCE_L2"
          ? `${orderBook.bidWallRatio.toFixed(2)}× bid/ask`
          : `${orderBook.imbalance >= 0 ? "+" : ""}${Math.round(orderBook.imbalance * 100)}% tilt`,
      detail:
        orderBook.source === "BINANCE_L2"
          ? `Live Binance L2: ${orderBook.bidVol} bids vs ${orderBook.askVol} asks`
          : "Intraday tick-rule volume imbalance",
      weight: orderBook.source === "BINANCE_L2" ? 0.22 : 0.16,
    },
    {
      id: "macro",
      label: macro ? macro.benchmarkName : "Market Index",
      emoji: "🌐",
      statusEmoji: mkDot(mkDir(macroScore)),
      score: roundTo(macroScore, 2),
      direction: mkDir(macroScore),
      summary: macro ? `${macro.changePct >= 0 ? "+" : ""}${macro.changePct.toFixed(2)}%` : "Unavailable",
      detail: macro ? `${macro.benchmarkName} (${macro.benchmarkSymbol}) today${macro.vixLevel ? ` · VIX ${macro.vixLevel.toFixed(1)}` : ""}` : "No benchmark data",
      weight: macro ? 0.14 : 0.02,
    },
    {
      id: "trend",
      label: "Multi-TF Trend",
      emoji: "📐",
      statusEmoji: mkDot(mkDir(trendScore)),
      score: roundTo(trendScore, 2),
      direction: mkDir(trendScore),
      summary: dailySlopeLabel,
      detail: `Kalman t=${snapshot.kalman.trendTStat.toFixed(2)} + 1M EMA alignment`,
      weight: 0.22,
    },
    {
      id: "momentum",
      label: "Momentum",
      emoji: "⚡",
      statusEmoji: mkDot(mkDir(momentumScore)),
      score: roundTo(momentumScore, 2),
      direction: mkDir(momentumScore),
      summary: `RSI ${snapshot.indicators.rsi14.toFixed(0)}`,
      detail: `RSI(14) ${snapshot.indicators.rsi14.toFixed(1)} · MACD slope`,
      weight: 0.11,
    },
    {
      id: "regime",
      label: "Market Mood",
      emoji: "🧠",
      statusEmoji: mkDot(mkDir(regimeScore)),
      score: roundTo(regimeScore, 2),
      direction: mkDir(regimeScore),
      summary: `${Math.round(snapshot.markov.bullProb * 100)}% bull`,
      detail: `HMM Bull ${Math.round(snapshot.markov.bullProb * 100)}% / Range ${Math.round(snapshot.markov.rangeProb * 100)}% / Bear ${Math.round(snapshot.markov.bearProb * 100)}%`,
      weight: 0.11,
    },
  ];

  // Weighted composite score (-100..+100)
  let wSum = 0;
  let scoreSum = 0;
  for (const f of factors) {
    scoreSum += f.score * f.weight;
    wSum += f.weight;
  }
  const compositeScore = clamp(Math.round((scoreSum / Math.max(0.1, wSum)) * 100), -100, 100);

  const bullCount = factors.filter((f) => f.direction === "UP").length;
  const bearCount = factors.filter((f) => f.direction === "DOWN").length;
  const maxAligned = Math.max(bullCount, bearCount);

  let convictionLabel: DeepResearchBundle["convictionLabel"] = "MIXED / WAIT";
  if (Math.abs(compositeScore) >= 34 && maxAligned >= 4) {
    convictionLabel = "HIGH CONVICTION";
  } else if (Math.abs(compositeScore) >= 16 && maxAligned >= 3) {
    convictionLabel = "MODERATE EDGE";
  }

  // Pick top 2 concrete drivers for human explanation
  const sortedDrivers = [...factors]
    .filter((f) => Math.abs(f.score) >= 0.16)
    .sort((a, b) => Math.abs(b.score * b.weight) - Math.abs(a.score * a.weight))
    .slice(0, 2);

  const headlineReason =
    sortedDrivers.length > 0
      ? `Driven by ${sortedDrivers.map((d) => `${d.emoji} ${d.label} (${d.summary})`).join(" + ")}`
      : "Signals are split right now — waiting for a cleaner breakout.";

  return {
    symbol: spec.symbol,
    generatedAt: Date.now(),
    news,
    newsSentiment: roundTo(newsSentiment, 2),
    orderBook,
    macro,
    factors,
    compositeScore,
    alignedBullCount: bullCount,
    alignedBearCount: bearCount,
    totalActiveFactors: factors.length,
    convictionLabel,
    headlineReason,
    newsSourceCount: news.length,
  };
}
