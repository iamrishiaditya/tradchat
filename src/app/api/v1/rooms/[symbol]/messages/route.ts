import { marketFeed } from "@/lib/market/feed";
import { generateRoomAiReply } from "@/lib/server/ai-copilot";
import { attachGuestCookieIfNeeded, getActorKey } from "@/lib/server/auth";
import { generateId } from "@/lib/server/crypto";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { realtimeBus } from "@/lib/server/realtime";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, postMessageSchema, symbolSchema } from "@/lib/server/validation";
import type { ChatMessage, ChatReplyPreview } from "@/lib/core/types";

/**
 * Lightweight room message sync endpoint used on initial Realtime subscribe,
 * tab focus/reconnect reconciliation, and as automatic fallback if WebSockets
 * are blocked by a corporate firewall or proxy.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `room_msgs:${ip}`, limit: 120, windowSec: 60 });
  if (!rl.allowed) {
    return errJson("RATE_LIMITED", "Too many message sync requests.", 429, rl);
  }

  const { symbol: rawSymbol } = await context.params;
  const symParsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!symParsed.success) {
    return errJson("INVALID_SYMBOL", "Invalid ticker symbol.", 400, rl);
  }

  const syncedAt = Date.now();
  const actor = await getActorKey(req);
  const messages = await dbRepo.getMessages(symParsed.data, 120, actor.key);

  const res = okJson(
    { messages, myActorId: actor.key, syncedAt },
    { rateLimit: rl }
  );
  attachGuestCookieIfNeeded(res, actor);
  return res;
}

export async function POST(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({
    key: `chat:${actor.isGuest ? ip : actor.key}`,
    limit: 35,
    windowSec: 60,
  });
  if (!rl.allowed) {
    return errJson("RATE_LIMITED", "Slow down a touch before sending again.", 429, rl);
  }

  const { symbol: rawSymbol } = await context.params;
  const symParsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!symParsed.success) {
    return errJson("INVALID_SYMBOL", "Invalid ticker symbol.", 400, rl);
  }

  let body: unknown;
  try {
    body = await safeReadJson(req, 4096);
  } catch {
    return errJson("BAD_REQUEST", "Request body is invalid or too large.", 400, rl);
  }

  const parsed = postMessageSchema.safeParse(body);
  if (!parsed.success) {
    return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);
  }

  const roomData = await marketFeed.getRoomMarketData(symParsed.data, "1d");
  if (!roomData) {
    return errJson("ROOM_NOT_FOUND", "Stock ticker not found.", 404, rl);
  }
  const spec = roomData.spec;

  // Optional threaded quote / reply preview
  let replyTo: ChatReplyPreview | undefined;
  if (parsed.data.replyToId) {
    const parent = await dbRepo.findMessage(spec.symbol, parsed.data.replyToId);
    if (parent) {
      replyTo = {
        id: parent.id,
        authorName: parent.authorName,
        text: parent.text.slice(0, 120),
      };
    }
  }

  const handle = actor.user?.handle ?? parsed.data.authorName ?? "Guest";
  const now = Date.now();
  const rawMessage: ChatMessage = {
    id: generateId("msg"),
    symbol: spec.symbol,
    authorType: "USER",
    authorId: actor.key,
    authorName: handle,
    authorBadge: actor.user?.plan === "PRO" || actor.user?.plan === "DESK" ? actor.user.plan : undefined,
    authorCountry: actor.user?.country ?? parsed.data.authorCountry,
    stance: parsed.data.stance,
    text: parsed.data.text,
    createdAt: now,
    replyTo,
    priceSnapshot: parsed.data.priceSnapshot ?? roomData.chart.price,
    reactions: [],
  };

  const userMessage = await dbRepo.addMessage(rawMessage, actor.key);
  realtimeBus.setTyping(spec.symbol, actor.key, handle, false);
  realtimeBus.publish(spec.symbol, { type: "message_new", message: userMessage });

  // Reply with grounded AI ONLY when the user explicitly writes @ai or /ai
  let aiMessage: ChatMessage | null = null;
  const lower = parsed.data.text.toLowerCase();
  if (lower.includes("@ai") || lower.includes("/ai")) {
    const snap = roomData.snapshot;
    const reply = await generateRoomAiReply(parsed.data.text, spec, snap);
    const rawAi: ChatMessage = {
      id: generateId("ai"),
      symbol: spec.symbol,
      authorType: "AI",
      authorId: "tradepulse_ai",
      authorName: "TradChat AI",
      authorBadge: "AI",
      stance:
        snap.insight.edgeScore > 12
          ? "BULL"
          : snap.insight.edgeScore < -12
            ? "BEAR"
            : "WATCH",
      text: reply.text,
      createdAt: Date.now(),
      replyTo: {
        id: rawMessage.id,
        authorName: rawMessage.authorName,
        text: rawMessage.text.slice(0, 90),
      },
      priceSnapshot: roomData.chart.price,
      reactions: [],
      aiMeta: {
        verdict: snap.insight.verdict,
        confidencePct: snap.insight.confidencePct,
        target5s: snap.forecasts["5s"].p50,
        target15s: snap.forecasts["15s"].p50,
        target60s: snap.forecasts["60s"].p50,
        probUp60s: snap.forecasts["60s"].probUp,
        bullets: reply.bullets,
      },
    };
    aiMessage = await dbRepo.addMessage(rawAi, actor.key);
    realtimeBus.publish(spec.symbol, { type: "message_new", message: aiMessage });
  }

  const res = okJson(
    { message: userMessage, aiMessage, myActorId: actor.key },
    { status: 201, rateLimit: rl }
  );
  attachGuestCookieIfNeeded(res, actor);
  return res;
}
