import { attachGuestCookieIfNeeded, getActorKey } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { realtimeBus } from "@/lib/server/realtime";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, reactMessageSchema, symbolSchema } from "@/lib/server/validation";

export async function POST(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `react:${ip}`, limit: 80, windowSec: 60 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many reactions.", 429, rl);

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

  const parsed = reactMessageSchema.safeParse(body);
  if (!parsed.success) {
    return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);
  }

  const updated = await dbRepo.toggleReactionByActor(
    symParsed.data,
    parsed.data.messageId,
    actor.key,
    parsed.data.emoji
  );
  if (!updated) return errJson("NOT_FOUND", "Message not found.", 404, rl);

  realtimeBus.publish(symParsed.data, { type: "message_react", message: updated });
  const res = okJson({ message: updated }, { rateLimit: rl });
  attachGuestCookieIfNeeded(res, actor);
  return res;
}
