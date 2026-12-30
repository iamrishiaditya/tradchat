import crypto from "node:crypto";
import type { NextResponse } from "next/server";
import type { UserProfile } from "../core/types";
import { signSessionToken, verifySessionToken } from "./crypto";
import { dbRepo } from "./repository";

export const SESSION_COOKIE_NAME = "tp_session";
export const GUEST_COOKIE_NAME = "tp_guest";

function parseCookieHeader(cookieHeader: string | null, name: string): string | null {
  if (!cookieHeader) return null;
  const pairs = cookieHeader.split(";");
  for (const pair of pairs) {
    const idx = pair.indexOf("=");
    if (idx === -1) continue;
    const k = pair.slice(0, idx).trim();
    if (k === name) {
      return decodeURIComponent(pair.slice(idx + 1).trim());
    }
  }
  return null;
}

export async function getSessionUser(req: Request): Promise<UserProfile | null> {
  const token = parseCookieHeader(req.headers.get("cookie"), SESSION_COOKIE_NAME);
  if (!token) return null;
  const payload = verifySessionToken(token);
  if (!payload) return null;
  const user = await dbRepo.findUserById(payload.uid);
  if (!user) return null;
  return dbRepo.sanitizeUser(user);
}

/**
 * Returns a stable actor identity for every real visitor (authenticated user
 * or persistent httpOnly guest cookie) so message edit/delete ownership,
 * reaction toggling, and poll voting are strictly real per person.
 */
export async function getActorKey(req: Request): Promise<{
  key: string;
  user: UserProfile | null;
  isGuest: boolean;
  newGuestToken?: string;
}> {
  const user = await getSessionUser(req);
  if (user) return { key: user.id, user, isGuest: false };

  const guest = parseCookieHeader(req.headers.get("cookie"), GUEST_COOKIE_NAME);
  if (guest && /^[A-Za-z0-9_-]{12,48}$/.test(guest)) {
    return { key: `guest_${guest}`, user: null, isGuest: true };
  }

  const freshToken = crypto.randomBytes(12).toString("base64url");
  return {
    key: `guest_${freshToken}`,
    user: null,
    isGuest: true,
    newGuestToken: freshToken,
  };
}

export function attachGuestCookieIfNeeded(
  res: NextResponse,
  actor: { newGuestToken?: string }
): void {
  if (!actor.newGuestToken) return;
  res.cookies.set({
    name: GUEST_COOKIE_NAME,
    value: actor.newGuestToken,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 365 * 86400,
  });
}

export function attachSessionCookie(res: NextResponse, user: UserProfile): void {
  const token = signSessionToken({
    uid: user.id,
    email: user.email,
    handle: user.handle,
  });
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: token,
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 7 * 86400,
  });
}

export function clearSessionCookie(res: NextResponse): void {
  res.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: "",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 0,
  });
}
