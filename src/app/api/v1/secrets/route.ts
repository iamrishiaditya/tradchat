import { getSessionUser } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, storeSecretSchema } from "@/lib/server/validation";

/**
 * AES-256-GCM encrypted user secret vault (broker webhooks / custom API keys).
 * Plaintext is NEVER returned to the client after storage.
 */
export async function GET(req: Request) {
  const user = await getSessionUser(req);
  if (!user) return errJson("UNAUTHORIZED", "Sign in to manage encrypted keys.", 401);
  return okJson({ secrets: await dbRepo.listUserSecrets(user.id) });
}

export async function POST(req: Request) {
  const user = await getSessionUser(req);
  if (!user) return errJson("UNAUTHORIZED", "Sign in to store encrypted keys.", 401);

  const rl = await checkRateLimit({ key: `secrets:${user.id}`, limit: 15, windowSec: 300 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many secret updates.", 429, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 2048);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400, rl);
  }
  const parsed = storeSecretSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);

  const record = await dbRepo.saveUserSecret(user.id, parsed.data.label, parsed.data.value);
  return okJson({ secret: record }, { status: 201, rateLimit: rl });
}
