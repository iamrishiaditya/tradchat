import { getSessionUser } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, watchlistToggleSchema } from "@/lib/server/validation";

export async function POST(req: Request) {
  const user = await getSessionUser(req);
  if (!user) return errJson("UNAUTHORIZED", "Sign in to save your watchlist.", 401);

  let body: unknown;
  try {
    body = await safeReadJson(req, 1024);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON.", 400);
  }
  const parsed = watchlistToggleSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400);

  const updated = await dbRepo.toggleWatchlist(user.id, parsed.data.symbol);
  if (!updated) return errJson("NOT_FOUND", "User not found.", 404);
  return okJson({ user: updated });
}
