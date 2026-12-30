import { NextResponse } from "next/server";
import type { ApiResponse, DataSourceMode } from "../core/types";
import type { RateLimitResult } from "./rate-limit";

export function okJson<T>(
  data: T,
  options?: {
    status?: number;
    source?: DataSourceMode;
    rateLimit?: RateLimitResult;
    cacheControl?: string;
  }
): NextResponse<ApiResponse<T>> {
  const engine = process.env.QUANT_ENGINE_RUST_URL?.trim() ? "RUST_AXUM" : "LOCAL_TS";
  const res = NextResponse.json<ApiResponse<T>>(
    {
      ok: true,
      data,
      meta: {
        source: options?.source,
        ts: Date.now(),
        engine,
      },
    },
    { status: options?.status ?? 200 }
  );

  res.headers.set("Cache-Control", options?.cacheControl ?? "no-store, max-age=0");
  res.headers.set("X-Content-Type-Options", "nosniff");
  if (options?.rateLimit) {
    res.headers.set("X-RateLimit-Limit", String(options.rateLimit.limit));
    res.headers.set("X-RateLimit-Remaining", String(options.rateLimit.remaining));
    res.headers.set("X-RateLimit-Reset", String(options.rateLimit.resetAtSec));
  }
  return res;
}

export function errJson(
  code: string,
  message: string,
  status = 400,
  rateLimit?: RateLimitResult
): NextResponse<ApiResponse<never>> {
  const res = NextResponse.json<ApiResponse<never>>(
    {
      ok: false,
      error: { code, message },
    },
    { status }
  );
  res.headers.set("Cache-Control", "no-store, max-age=0");
  res.headers.set("X-Content-Type-Options", "nosniff");
  if (rateLimit) {
    res.headers.set("X-RateLimit-Limit", String(rateLimit.limit));
    res.headers.set("X-RateLimit-Remaining", String(rateLimit.remaining));
    res.headers.set("X-RateLimit-Reset", String(rateLimit.resetAtSec));
  }
  return res;
}

/**
 * Safely parses JSON body with a hard byte limit to avoid payload abuse.
 */
export async function safeReadJson(req: Request, maxBytes = 16_384): Promise<unknown> {
  const text = await req.text();
  if (text.length > maxBytes) {
    throw new Error("PAYLOAD_TOO_LARGE");
  }
  if (!text.trim()) return {};
  return JSON.parse(text);
}
