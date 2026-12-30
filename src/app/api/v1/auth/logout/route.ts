import { clearSessionCookie } from "@/lib/server/auth";
import { okJson } from "@/lib/server/http";

export async function POST() {
  const res = okJson({ signedOut: true });
  clearSessionCookie(res);
  return res;
}
