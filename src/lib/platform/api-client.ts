import type { ApiResponse } from "../core/types";
import { getApiBaseUrl } from "./adapter";

/**
 * Typed client wrapper for all `/api/v1/*` endpoints.
 * Includes timeout protection and one quick automatic retry on transient
 * network hiccups so momentary restarts never leave the UI stuck.
 */
export async function apiFetch<T>(
  path: string,
  init?: RequestInit
): Promise<ApiResponse<T>> {
  const base = getApiBaseUrl();
  const url = `${base}${path}`;

  for (let attempt = 0; attempt < 2; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000);
    try {
      const res = await fetch(url, {
        ...init,
        signal: init?.signal ?? controller.signal,
        credentials: "include",
        headers: {
          "Content-Type": "application/json",
          ...(init?.headers ?? {}),
        },
        cache: "no-store",
      });
      clearTimeout(timeout);

      const contentType = res.headers.get("content-type") ?? "";
      if (!contentType.includes("application/json")) {
        if (attempt === 0) {
          await new Promise((r) => setTimeout(r, 350));
          continue;
        }
        return {
          ok: false,
          error: {
            code: "BAD_RESPONSE",
            message: `Server returned HTTP ${res.status}. Please retry.`,
          },
        };
      }
      return (await res.json()) as ApiResponse<T>;
    } catch {
      clearTimeout(timeout);
      if (attempt === 0) {
        await new Promise((r) => setTimeout(r, 350));
        continue;
      }
    }
  }

  return {
    ok: false,
    error: {
      code: "NETWORK_ERROR",
      message: "Could not reach the TradChat server. Please click Retry.",
    },
  };
}
