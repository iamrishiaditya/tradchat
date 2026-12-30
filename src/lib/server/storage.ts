export interface StorageAdapterStatus {
  provider: "CLOUDFLARE_R2" | "LOCAL_MEMORY";
  configured: boolean;
  bucket?: string;
}

/**
 * Cloudflare R2 (S3-compatible, zero egress) adapter status & key sanitizer.
 * Gated cleanly behind R2_* env vars so local dev runs immediately.
 */
export function getStorageStatus(): StorageAdapterStatus {
  const configured = Boolean(
    process.env.R2_ACCOUNT_ID?.trim() &&
      process.env.R2_ACCESS_KEY_ID?.trim() &&
      process.env.R2_SECRET_ACCESS_KEY?.trim() &&
      process.env.R2_BUCKET_NAME?.trim()
  );
  return {
    provider: configured ? "CLOUDFLARE_R2" : "LOCAL_MEMORY",
    configured,
    bucket: configured ? process.env.R2_BUCKET_NAME?.trim() : undefined,
  };
}

export function sanitizeUploadObjectKey(userId: string, rawFilename: string): string {
  const safeUser = userId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 32) || "anon";
  const safeName = rawFilename
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/\.+/g, ".")
    .slice(0, 64);
  return `uploads/${safeUser}/${Date.now()}-${safeName}`;
}
