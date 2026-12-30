import { fetchFastLiveQuote } from "@/lib/market/global-market";
import { errJson, okJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { symbolSchema } from "@/lib/server/validation";

/**
 * Lightweight high-frequency live quote endpoint polled every ~2s by the UI.
 * Uses Binance real-time 24/7 spot trades for `*-USD` crypto and Yahoo 1m
 * live exchange quotes for global stocks/indices/FX.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `quote:${ip}`, limit: 300, windowSec: 60 });
  if (!rl.allowed) {
    return errJson("RATE_LIMITED", "Too many quote updates.", 429, rl);
  }

  const { symbol: rawSymbol } = await context.params;
  const parsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!parsed.success) {
    return errJson("INVALID_SYMBOL", "Invalid ticker symbol.", 400, rl);
  }

  const url = new URL(req.url);
  const prevRaw = Number(url.searchParams.get("prevClose") ?? 0);
  const knownPrevClose = Number.isFinite(prevRaw) && prevRaw > 0 ? prevRaw : undefined;

  const quote = await fetchFastLiveQuote(parsed.data, knownPrevClose);
  if (!quote) {
    return errJson("QUOTE_UNAVAILABLE", "Live quote temporarily unavailable.", 404, rl);
  }

  return okJson(
    { quote },
    {
      source: quote.source,
      rateLimit: rl,
      cacheControl: "public, s-maxage=2, stale-while-revalidate=6",
    }
  );
}
