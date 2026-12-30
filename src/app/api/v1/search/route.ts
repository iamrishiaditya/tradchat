import { searchGlobalStocks } from "@/lib/market/global-market";
import { INSTRUMENTS } from "@/lib/market/instruments";
import { errJson, okJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";

/**
 * Global stock search across ALL world exchanges (NSE, BSE, NASDAQ, NYSE,
 * LSE, XETRA, EURONEXT, TSE, HKEX, KRX, TSX, ASX, B3, Crypto, Indices).
 */
export async function GET(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `search:${ip}`, limit: 90, windowSec: 60 });
  if (!rl.allowed) {
    return errJson("RATE_LIMITED", "Too many searches — pause a second.", 429, rl);
  }

  const url = new URL(req.url);
  const q = url.searchParams.get("q")?.trim() ?? "";

  if (!q) {
    return okJson(
      {
        results: INSTRUMENTS.slice(0, 12).map((i) => ({
          symbol: i.symbol,
          displaySymbol: i.displaySymbol,
          name: i.name,
          exchange: i.exchange,
          quoteType: i.region === "CRYPTO" ? "CRYPTOCURRENCY" : "EQUITY",
          region: i.region,
          countryCode: i.countryCode,
        })),
        liveSearch: false,
      },
      { rateLimit: rl }
    );
  }

  if (q.length > 60) {
    return errJson("QUERY_TOO_LONG", "Search query must be under 60 characters.", 400, rl);
  }

  // First try REAL live worldwide search
  const liveResults = await searchGlobalStocks(q);
  if (liveResults.length > 0) {
    return okJson(
      { results: liveResults, liveSearch: true },
      { rateLimit: rl, cacheControl: "public, s-maxage=60, stale-while-revalidate=300" }
    );
  }

  // Honest fallback to local catalog matches if search API is unreachable
  const lower = q.toLowerCase();
  const localMatches = INSTRUMENTS.filter(
    (i) =>
      i.symbol.toLowerCase().includes(lower) ||
      i.displaySymbol.toLowerCase().includes(lower) ||
      i.name.toLowerCase().includes(lower)
  ).map((i) => ({
    symbol: i.symbol,
    displaySymbol: i.displaySymbol,
    name: i.name,
    exchange: i.exchange,
    quoteType: i.region === "CRYPTO" ? "CRYPTOCURRENCY" : "EQUITY",
    region: i.region,
    countryCode: i.countryCode,
  }));

  return okJson({ results: localMatches, liveSearch: false }, { rateLimit: rl });
}
