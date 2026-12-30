import { marketFeed } from "@/lib/market/feed";
import { getActorKey } from "@/lib/server/auth";
import { generateId } from "@/lib/server/crypto";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { dataStore } from "@/lib/server/store";
import { closePaperOrderSchema, formatZodError, paperOrderSchema } from "@/lib/server/validation";
import type { PaperPosition } from "@/lib/core/types";

export async function GET(req: Request) {
  const actor = await getActorKey(req);
  const positions = dataStore.getPaperPositions(actor.key);
  const enriched = await Promise.all(
    positions.map(async (p) => {
      const snap = await marketFeed.getSnapshot(p.symbol);
      const currentPrice = snap?.price ?? p.entryPrice;
      const dir = p.side === "LONG" ? 1 : -1;
      const unrealizedPnl =
        p.status === "OPEN" ? Math.round((currentPrice - p.entryPrice) * p.quantity * dir * 100) / 100 : 0;
      return { ...p, currentPrice, unrealizedPnl };
    })
  );
  return okJson({
    positions: enriched,
    paperBalance: actor.user?.paperBalance ?? 25_000,
    isGuest: actor.isGuest,
  });
}

export async function POST(req: Request) {
  const actor = await getActorKey(req);
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `paper:${actor.isGuest ? ip : actor.key}`, limit: 30, windowSec: 60 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many paper orders.", 429, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 2048);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400, rl);
  }
  const parsed = paperOrderSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);

  const roomData = await marketFeed.getRoomMarketData(parsed.data.symbol, "1d");
  if (!roomData) return errJson("ROOM_NOT_FOUND", "Unknown ticker symbol.", 404, rl);
  const spec = roomData.spec;
  const snap = roomData.snapshot;

  if (actor.user && parsed.data.notionalUsd > actor.user.paperBalance) {
    return errJson("INSUFFICIENT_PAPER_BALANCE", "Paper notional exceeds available virtual balance.", 400, rl);
  }

  const quantity = parsed.data.notionalUsd / Math.max(1e-6, snap.price);
  const stopDist = (snap.risk.suggestedStopBps / 10000) * snap.price;
  const targetDist = (snap.risk.suggestedTargetBps / 10000) * snap.price;
  const dir = parsed.data.side === "LONG" ? 1 : -1;

  const position: PaperPosition = {
    id: generateId("pos"),
    symbol: spec.symbol,
    side: parsed.data.side,
    entryPrice: snap.price,
    quantity,
    notionalUsd: parsed.data.notionalUsd,
    stopPrice: Math.max(spec.tickSize, snap.price - dir * stopDist),
    targetPrice: Math.max(spec.tickSize, snap.price + dir * targetDist),
    openedAt: Date.now(),
    status: "OPEN",
    aiVerdictAtEntry: snap.insight.verdict,
  };

  dataStore.openPaperPosition(actor.key, position);
  return okJson({ position }, { status: 201, rateLimit: rl });
}

export async function DELETE(req: Request) {
  const actor = await getActorKey(req);
  let body: unknown;
  try {
    body = await safeReadJson(req, 1024);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400);
  }
  const parsed = closePaperOrderSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400);

  const positions = dataStore.getPaperPositions(actor.key);
  const target = positions.find((p) => p.id === parsed.data.positionId && p.status === "OPEN");
  if (!target) return errJson("NOT_FOUND", "Open paper position not found.", 404);

  const snap = await marketFeed.getSnapshot(target.symbol);
  const closed = dataStore.closePaperPosition(actor.key, target.id, snap?.price ?? target.entryPrice);
  if (!closed) return errJson("NOT_FOUND", "Position could not be closed.", 404);
  return okJson({ position: closed });
}
