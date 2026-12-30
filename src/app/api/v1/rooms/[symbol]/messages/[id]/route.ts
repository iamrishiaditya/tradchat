import { attachGuestCookieIfNeeded, getActorKey } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { realtimeBus } from "@/lib/server/realtime";
import { dbRepo } from "@/lib/server/repository";
import { editMessageSchema, formatZodError, symbolSchema } from "@/lib/server/validation";

export async function PATCH(
  req: Request,
  context: { params: Promise<{ symbol: string; id: string }> }
) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `msg_edit:${ip}`, limit: 40, windowSec: 60 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many edits.", 429, rl);

  const { symbol: rawSymbol, id: messageId } = await context.params;
  const symParsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!symParsed.success) return errJson("INVALID_SYMBOL", "Invalid symbol.", 400, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 2048);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400, rl);
  }
  const parsed = editMessageSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);

  if (typeof parsed.data.pinned === "boolean") {
    const pinnedMsg = await dbRepo.setPinned(symParsed.data, messageId, parsed.data.pinned, actor.key);
    if (!pinnedMsg) return errJson("NOT_FOUND", "Message not found.", 404, rl);
    realtimeBus.publish(symParsed.data, { type: "message_pin", message: pinnedMsg });
    const res = okJson({ message: pinnedMsg }, { rateLimit: rl });
    attachGuestCookieIfNeeded(res, actor);
    return res;
  }

  if (parsed.data.text) {
    const result = await dbRepo.editMessage(symParsed.data, messageId, actor.key, parsed.data.text);
    if (result.status === "NOT_FOUND") return errJson("NOT_FOUND", "Message not found.", 404, rl);
    if (result.status === "FORBIDDEN") {
      return errJson("FORBIDDEN", "You can only edit your own messages.", 403, rl);
    }
    if (result.status === "OK") {
      realtimeBus.publish(symParsed.data, { type: "message_edit", message: result.message });
      const res = okJson({ message: result.message }, { rateLimit: rl });
      attachGuestCookieIfNeeded(res, actor);
      return res;
    }
  }

  return errJson("BAD_REQUEST", "Nothing to update.", 400, rl);
}

export async function DELETE(
  req: Request,
  context: { params: Promise<{ symbol: string; id: string }> }
) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `msg_del:${ip}`, limit: 40, windowSec: 60 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many deletes.", 429, rl);

  const { symbol: rawSymbol, id: messageId } = await context.params;
  const symParsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!symParsed.success) return errJson("INVALID_SYMBOL", "Invalid symbol.", 400, rl);

  const result = await dbRepo.deleteMessage(symParsed.data, messageId, actor.key);
  if (result.status === "NOT_FOUND") return errJson("NOT_FOUND", "Message not found.", 404, rl);
  if (result.status === "FORBIDDEN") {
    return errJson("FORBIDDEN", "You can only delete your own messages.", 403, rl);
  }

  realtimeBus.publish(symParsed.data, { type: "message_delete", messageId });
  const res = okJson({ deletedId: messageId }, { rateLimit: rl });
  attachGuestCookieIfNeeded(res, actor);
  return res;
}
