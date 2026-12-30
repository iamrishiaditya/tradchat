import { marketFeed } from "@/lib/market/feed";
import { errJson, okJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";

export async function GET(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `rooms:${ip}`, limit: 120, windowSec: 60 });
  if (!rl.allowed) {
    return errJson("RATE_LIMITED", "Too many requests — slow down a moment.", 429, rl);
  }

  const url = new URL(req.url);
  const region = url.searchParams.get("region")?.toUpperCase();
  const q = url.searchParams.get("q")?.trim().toLowerCase();

  let rooms = await marketFeed.getRoomSummariesAsync();
  if (region && region !== "ALL") {
    rooms = rooms.filter((r) => r.spec.region === region);
  }
  if (q && q.length <= 40) {
    rooms = rooms.filter(
      (r) =>
        r.spec.symbol.toLowerCase().includes(q) ||
        r.spec.displaySymbol.toLowerCase().includes(q) ||
        r.spec.name.toLowerCase().includes(q) ||
        r.spec.sector.toLowerCase().includes(q)
    );
  }

  return okJson(
    { rooms },
    {
      source: rooms[0]?.source ?? "SIMULATED",
      rateLimit: rl,
      cacheControl: "public, s-maxage=12, stale-while-revalidate=45",
    }
  );
}
