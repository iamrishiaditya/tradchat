import { attachGuestCookieIfNeeded, getActorKey } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, symbolSchema, voteSentimentSchema } from "@/lib/server/validation";

export async function POST(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `vote:${actor.isGuest ? ip : actor.key}`, limit: 40, windowSec: 60 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Slow down on voting.", 429, rl);

  const { symbol: rawSymbol } = await context.params;
  const symParsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!symParsed.success) {
    return errJson("INVALID_SYMBOL", "Invalid ticker symbol.", 400, rl);
  }

  let body: unknown;
  try {
    body = await safeReadJson(req, 1024);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400, rl);
  }

  const parsed = voteSentimentSchema.safeParse(body);
  if (!parsed.success) {
    return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);
  }

  const sentiment = await dbRepo.castSentimentVote(symParsed.data, actor.key, parsed.data.stance);
  const res = okJson({ sentiment }, { rateLimit: rl });
  attachGuestCookieIfNeeded(res, actor);
  return res;
}
