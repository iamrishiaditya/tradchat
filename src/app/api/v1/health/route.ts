import { okJson } from "@/lib/server/http";
import { getBackendIntegrationStatus } from "@/lib/server/store";
import { isSupabaseConfigured, supabaseStore } from "@/lib/server/supabase-store";
import { INSTRUMENTS } from "@/lib/market/instruments";

export async function GET() {
  const supabaseConfigured = isSupabaseConfigured();
  const supabaseReachable = supabaseConfigured ? await supabaseStore.ping() : false;

  return okJson({
    service: "TradChat API v1",
    status: "healthy",
    roomsCount: INSTRUMENTS.length,
    adapters: getBackendIntegrationStatus(),
    supabase: {
      configured: supabaseConfigured,
      reachable: supabaseReachable,
    },
    edgeCacheEnabled: true,
    uptimeSec: Math.round(process.uptime()),
  });
}
