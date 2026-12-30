import { marketFeed } from "@/lib/market/feed";
import { fetchGlobalChart, type ChartRange } from "@/lib/market/global-market";
import { buildClearAiSummary } from "@/lib/quant/horizons";
import { logReturns, std } from "@/lib/quant/math-utils";
import { runDeepResearch } from "@/lib/research/deep-signals";
import { attachGuestCookieIfNeeded, getActorKey } from "@/lib/server/auth";
import { errJson, okJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { getPublicRealtimeConfig, realtimeBus } from "@/lib/server/realtime";
import { dbRepo } from "@/lib/server/repository";
import { symbolSchema } from "@/lib/server/validation";

const VALID_RANGES = new Set<ChartRange>(["1d", "5d", "1mo", "6mo", "1y"]);

export async function GET(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `room_snap:${ip}`, limit: 180, windowSec: 60 });
  if (!rl.allowed) {
    return errJson("RATE_LIMITED", "Too many requests — pausing briefly.", 429, rl);
  }

  const { symbol: rawSymbol } = await context.params;
  const parsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!parsed.success) {
    return errJson("INVALID_SYMBOL", "Unsupported ticker symbol format.", 400, rl);
  }

  const url = new URL(req.url);
  const rawRange = (url.searchParams.get("range") || "1d") as ChartRange;
  const range: ChartRange = VALID_RANGES.has(rawRange) ? rawRange : "1d";

  // Load current chart/intraday payload + cached 1mo daily context for honest 1d/7d vol scaling
  const [payload, monthly] = await Promise.all([
    marketFeed.getRoomMarketData(parsed.data, range),
    fetchGlobalChart(parsed.data, "1mo"),
  ]);

  if (!payload) {
    return errJson(
      "SYMBOL_NOT_FOUND",
      `Could not find live market data for "${parsed.data}". Try searching by company name.`,
      404,
      rl
    );
  }

  let dailyAnnualVolPct: number | undefined;
  if (monthly && monthly.points.length >= 10) {
    const dailyRets = logReturns(monthly.points.map((p) => p.price));
    const annDays = payload.spec.region === "CRYPTO" ? 365 : 252;
    const computed = std(dailyRets, 1) * Math.sqrt(annDays) * 100;
    if (Number.isFinite(computed) && computed > 3 && computed < 250) {
      dailyAnnualVolPct = computed;
    }
  }

  const deepResearch = await runDeepResearch(payload.spec, payload.snapshot, monthly);
  const aiSummary = buildClearAiSummary(
    payload.spec,
    payload.snapshot,
    dailyAnnualVolPct,
    deepResearch
  );
  const messagesSyncedAt = Date.now();
  const actor = await getActorKey(req);
  const [messages, sentiment] = await Promise.all([
    dbRepo.getMessages(payload.spec.symbol, 120, actor.key),
    dbRepo.getSentiment(payload.spec.symbol, actor.key),
  ]);
  const presence = realtimeBus.getPresence(payload.spec.symbol);

  const res = okJson(
    {
      spec: payload.spec,
      snapshot: payload.snapshot,
      chart: payload.chart,
      aiSummary,
      deepResearch,
      messages,
      messagesSyncedAt,
      realtime: getPublicRealtimeConfig(),
      sentiment,
      onlineTraders: presence.onlineCount,
      onlineMembers: presence.members,
      myActorId: actor.key,
    },
    { source: payload.chart.source, rateLimit: rl }
  );
  attachGuestCookieIfNeeded(res, actor);
  return res;
}
