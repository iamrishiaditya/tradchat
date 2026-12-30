import { getSessionUser } from "@/lib/server/auth";
import { okJson } from "@/lib/server/http";
import { getBackendIntegrationStatus } from "@/lib/server/store";

export async function GET(req: Request) {
  const user = await getSessionUser(req);
  return okJson({
    user,
    adapters: getBackendIntegrationStatus(),
  });
}
