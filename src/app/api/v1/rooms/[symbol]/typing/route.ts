import { attachGuestCookieIfNeeded, getActorKey } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { realtimeBus } from "@/lib/server/realtime";
import { formatZodError, symbolSchema, typingSchema } from "@/lib/server/validation";

export async function POST(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `typing:${ip}`, limit: 90, windowSec: 60 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many typing events.", 429, rl);

  const { symbol: rawSymbol } = await context.params;
  const symParsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!symParsed.success) return errJson("INVALID_SYMBOL", "Invalid symbol.", 400, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 512);
  } catch {
    return errJson("BAD_REQUEST", "Invalid payload.", 400, rl);
  }
  const parsed = typingSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);

  const handle = actor.user?.handle ?? parsed.data.handle ?? "Guest";
  realtimeBus.setTyping(symParsed.data, actor.key, handle, parsed.data.isTyping);

  const res = okJson({ ok: true }, { rateLimit: rl });
  attachGuestCookieIfNeeded(res, actor);
  return res;
}
