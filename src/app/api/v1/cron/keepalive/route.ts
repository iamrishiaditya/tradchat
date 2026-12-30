import crypto from "node:crypto";
import { errJson, okJson } from "@/lib/server/http";
import { isSupabaseConfigured, supabaseStore } from "@/lib/server/supabase-store";

/**
 * Free-tier Supabase anti-pause keepalive + automatic DB pruning cron endpoint.
 * Prevents Supabase's 7-day inactivity pause AND keeps chat_messages well under
 * the 500 MB forever-free storage limit by pruning old non-pinned messages.
 *
 * Protected by `CRON_SECRET` Bearer header using constant-time comparison.
 */
export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET?.trim();
  if (secret) {
    const provided = req.headers.get("authorization") ?? "";
    const expected = `Bearer ${secret}`;
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return errJson("UNAUTHORIZED", "Invalid cron secret.", 401);
    }
  } else if (process.env.NODE_ENV === "production") {
    return errJson("NOT_CONFIGURED", "CRON_SECRET must be set in production.", 503);
  }

  if (!isSupabaseConfigured()) {
    return okJson({
      database: "LOCAL_ATOMIC_JSON",
      supabaseConnected: false,
      pruned: 0,
    });
  }

  const reachable = await supabaseStore.ping();
  const pruned = reachable ? await supabaseStore.pruneOldMessages(250) : 0;

  return okJson({
    database: "SUPABASE_POSTGRES",
    supabaseConnected: reachable,
    pruned,
  });
}
