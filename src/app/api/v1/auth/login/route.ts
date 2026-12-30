import { attachSessionCookie } from "@/lib/server/auth";
import { verifyPassword } from "@/lib/server/crypto";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, loginSchema } from "@/lib/server/validation";

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `auth_login:${ip}`, limit: 20, windowSec: 300 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many login attempts. Wait a moment.", 429, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 4096);
  } catch {
    return errJson("BAD_REQUEST", "Invalid request body.", 400, rl);
  }

  const parsed = loginSchema.safeParse(body);
  if (!parsed.success) {
    return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);
  }

  const stored = await dbRepo.findUserByEmail(parsed.data.email);
  // Constant-time password verify; generic error prevents user enumeration
  if (!stored || !verifyPassword(parsed.data.password, stored.passwordHash)) {
    return errJson("INVALID_CREDENTIALS", "Incorrect email or password.", 401, rl);
  }

  const user = dbRepo.sanitizeUser(stored);
  const res = okJson({ user }, { rateLimit: rl });
  attachSessionCookie(res, user);
  return res;
}
