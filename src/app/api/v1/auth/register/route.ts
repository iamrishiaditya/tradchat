import { attachSessionCookie } from "@/lib/server/auth";
import { hashPassword } from "@/lib/server/crypto";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { checkRateLimit, getClientIp } from "@/lib/server/rate-limit";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, registerSchema } from "@/lib/server/validation";

export async function POST(req: Request) {
  const ip = getClientIp(req);
  const rl = await checkRateLimit({ key: `auth_reg:${ip}`, limit: 10, windowSec: 300 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many signup attempts. Try again shortly.", 429, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 4096);
  } catch {
    return errJson("BAD_REQUEST", "Invalid request body.", 400, rl);
  }

  const parsed = registerSchema.safeParse(body);
  if (!parsed.success) {
    return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);
  }

  if (await dbRepo.findUserByEmail(parsed.data.email)) {
    return errJson("EMAIL_EXISTS", "An account with that email already exists.", 409, rl);
  }

  const passwordHash = hashPassword(parsed.data.password);
  const user = await dbRepo.createUser({
    email: parsed.data.email,
    passwordHash,
    handle: parsed.data.handle,
    country: parsed.data.country,
  });

  const res = okJson({ user }, { status: 201, rateLimit: rl });
  attachSessionCookie(res, user);
  return res;
}
