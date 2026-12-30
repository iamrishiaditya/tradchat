import crypto from "node:crypto";
import { getActorKey } from "@/lib/server/auth";
import { realtimeBus } from "@/lib/server/realtime";
import { symbolSchema } from "@/lib/server/validation";

export const dynamic = "force-dynamic";

/**
 * Real-time Server-Sent Events (SSE) stream for live room chat:
 * pushes new messages, edits, deletes, pins, reactions, typing indicators,
 * and genuine connected presence count instantaneously across tabs/users.
 */
export async function GET(
  req: Request,
  context: { params: Promise<{ symbol: string }> }
) {
  const { symbol: rawSymbol } = await context.params;
  const parsed = symbolSchema.safeParse(decodeURIComponent(rawSymbol));
  if (!parsed.success) {
    return new Response("Invalid symbol", { status: 400 });
  }

  const symbol = parsed.data;
  const actor = await getActorKey(req);
  const url = new URL(req.url);
  const rawHandle = url.searchParams.get("handle")?.trim().slice(0, 24);
  const handle =
    actor.user?.handle ||
    (rawHandle && /^[A-Za-z0-9_.\- ]+$/.test(rawHandle) ? rawHandle : "Guest");

  const clientId = `${actor.key}:${crypto.randomBytes(4).toString("hex")}`;
  const encoder = new TextEncoder();

  let cleanup: (() => void) | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const send = (payload: unknown) => {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(payload)}\n\n`));
        } catch {
          // Stream closed
        }
      };

      // Subscribe & announce real live presence immediately
      const unsub = realtimeBus.subscribe(symbol, clientId, handle, send);
      send({ type: "connected", symbol, actorId: actor.key });
      send({ type: "presence", ...realtimeBus.getPresence(symbol) });

      heartbeat = setInterval(() => {
        try {
          controller.enqueue(encoder.encode(": ping\n\n"));
        } catch {
          if (heartbeat) clearInterval(heartbeat);
        }
      }, 20_000);

      cleanup = () => {
        if (heartbeat) clearInterval(heartbeat);
        unsub();
      };

      req.signal.addEventListener("abort", () => {
        if (cleanup) cleanup();
        try {
          controller.close();
        } catch {
          // Already closed
        }
      });
    },
    cancel() {
      if (cleanup) cleanup();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
