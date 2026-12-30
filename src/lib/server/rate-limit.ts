export interface RateLimitResult {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAtSec: number;
  provider: "UPSTASH_REDIS" | "MEMORY";
}

interface MemoryBucket {
  count: number;
  resetAt: number;
}

const g = globalThis as unknown as { __tpRateLimits?: Map<string, MemoryBucket> };
const memoryBuckets = g.__tpRateLimits ?? new Map<string, MemoryBucket>();
g.__tpRateLimits = memoryBuckets;

export function getClientIp(req: Request): string {
  const xff = req.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first && first.length <= 64) return first;
  }
  const xReal = req.headers.get("x-real-ip")?.trim();
  if (xReal && xReal.length <= 64) return xReal;
  return "127.0.0.1";
}

/**
 * Per-IP / per-user fixed-window rate limiter backed by Upstash Redis REST API
 * when configured (zero connection-pool overhead on serverless/edge), with a
 * safe in-memory fallback for local development.
 */
export async function checkRateLimit(params: {
  key: string;
  limit: number;
  windowSec: number;
}): Promise<RateLimitResult> {
  const { key, limit, windowSec } = params;
  const url = process.env.UPSTASH_REDIS_REST_URL?.trim();
  const token = process.env.UPSTASH_REDIS_REST_TOKEN?.trim();
  const nowSec = Math.floor(Date.now() / 1000);

  if (url && token) {
    try {
      const redisKey = `tp:rl:${key}:${Math.floor(nowSec / windowSec)}`;
      const res = await fetch(`${url.replace(/\/$/, "")}/pipeline`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify([
          ["INCR", redisKey],
          ["EXPIRE", redisKey, windowSec + 5],
        ]),
        cache: "no-store",
      });
      if (res.ok) {
        const json = (await res.json()) as { result?: number }[];
        const count = Number(json[0]?.result ?? 1);
        const resetAtSec = (Math.floor(nowSec / windowSec) + 1) * windowSec;
        return {
          allowed: count <= limit,
          limit,
          remaining: Math.max(0, limit - count),
          resetAtSec,
          provider: "UPSTASH_REDIS",
        };
      }
    } catch {
      // Safe fallback to in-memory limiter if Upstash is temporarily unreachable
    }
  }

  // Cleanup periodically to prevent unbounded memory growth
  if (memoryBuckets.size > 4000) {
    for (const [k, v] of memoryBuckets.entries()) {
      if (v.resetAt <= nowSec) memoryBuckets.delete(k);
    }
  }

  const windowEnd = (Math.floor(nowSec / windowSec) + 1) * windowSec;
  const bucketKey = `${key}`;
  const existing = memoryBuckets.get(bucketKey);

  if (!existing || existing.resetAt <= nowSec) {
    memoryBuckets.set(bucketKey, { count: 1, resetAt: windowEnd });
    return {
      allowed: true,
      limit,
      remaining: Math.max(0, limit - 1),
      resetAtSec: windowEnd,
      provider: "MEMORY",
    };
  }

  existing.count += 1;
  return {
    allowed: existing.count <= limit,
    limit,
    remaining: Math.max(0, limit - existing.count),
    resetAtSec: existing.resetAt,
    provider: "MEMORY",
  };
}
