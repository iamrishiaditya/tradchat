import crypto from "node:crypto";

const EPHEMERAL_FALLBACK = crypto.randomBytes(32).toString("hex");

function getSessionSecret(): Buffer {
  const configured = process.env.SESSION_SECRET?.trim();
  if (configured && configured.length >= 16) {
    return crypto.createHash("sha256").update(configured).digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("SESSION_SECRET must be set in production (min 16 chars).");
  }
  // Safe dev-only key persisted across hot reloads in process global
  const g = globalThis as unknown as { __tpDevSessionSecret?: string };
  if (!g.__tpDevSessionSecret) g.__tpDevSessionSecret = EPHEMERAL_FALLBACK;
  return crypto.createHash("sha256").update(g.__tpDevSessionSecret).digest();
}

function getEncryptionKey(): Buffer {
  const configured = process.env.ENCRYPTION_MASTER_KEY?.trim();
  if (configured && /^[0-9a-fA-F]{64}$/.test(configured)) {
    return Buffer.from(configured, "hex");
  }
  if (configured && configured.length >= 16) {
    return crypto.createHash("sha256").update(configured).digest();
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("ENCRYPTION_MASTER_KEY must be set in production.");
  }
  const g = globalThis as unknown as { __tpDevEncSecret?: string };
  if (!g.__tpDevEncSecret) g.__tpDevEncSecret = crypto.randomBytes(32).toString("hex");
  return crypto.createHash("sha256").update(g.__tpDevEncSecret).digest();
}

/**
 * Password hashing via scrypt (memory-hard) with random 16-byte salt.
 * Stored format: `scrypt:<saltHex>:<hashHex>`.
 */
export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const derived = crypto.scryptSync(password, salt, 64, {
    N: 16384,
    r: 8,
    p: 1,
  });
  return `scrypt:${salt.toString("hex")}:${derived.toString("hex")}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const parts = stored.split(":");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, hashHex] = parts;
  if (!saltHex || !hashHex) return false;
  if (!/^[0-9a-fA-F]+$/.test(saltHex) || !/^[0-9a-fA-F]+$/.test(hashHex)) return false;
  if (saltHex.length !== 32 || hashHex.length < 64 || hashHex.length % 2 !== 0) return false;
  try {
    const salt = Buffer.from(saltHex, "hex");
    const expected = Buffer.from(hashHex, "hex");
    if (salt.length !== 16 || expected.length < 32) return false;
    const derived = crypto.scryptSync(password, salt, expected.length, {
      N: 16384,
      r: 8,
      p: 1,
    });
    if (derived.length !== expected.length) return false;
    return crypto.timingSafeEqual(derived, expected);
  } catch {
    return false;
  }
}

/**
 * Authenticated encryption for user secrets (broker keys, webhooks, etc.)
 * using AES-256-GCM with fresh 12-byte IV per secret.
 * Format: `v1:<ivHex>:<tagHex>:<ciphertextHex>`.
 */
export function encryptSecret(plaintext: string): string {
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(payload: string): string {
  const parts = payload.split(":");
  if (parts.length !== 4 || parts[0] !== "v1") {
    throw new Error("Invalid encrypted secret format");
  }
  const [, ivHex, tagHex, dataHex] = parts;
  if (!ivHex || !tagHex || !dataHex) throw new Error("Corrupted secret payload");
  const key = getEncryptionKey();
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export interface SessionPayload {
  uid: string;
  email: string;
  handle: string;
  exp: number; // epoch ms
}

/** Signed compact HMAC-SHA256 session token (headerless JWT-like format). */
export function signSessionToken(payload: Omit<SessionPayload, "exp">, ttlMs = 7 * 86400_000): string {
  const full: SessionPayload = { ...payload, exp: Date.now() + ttlMs };
  const body = Buffer.from(JSON.stringify(full), "utf8").toString("base64url");
  const sig = crypto
    .createHmac("sha256", getSessionSecret())
    .update(body)
    .digest("base64url");
  return `${body}.${sig}`;
}

export function verifySessionToken(token: string): SessionPayload | null {
  const parts = token.split(".");
  if (parts.length !== 2) return null;
  const [body, sig] = parts;
  if (!body || !sig) return null;

  try {
    const expectedSig = crypto
      .createHmac("sha256", getSessionSecret())
      .update(body)
      .digest();
    const actualSig = Buffer.from(sig, "base64url");
    if (expectedSig.length !== actualSig.length) return null;
    if (!crypto.timingSafeEqual(expectedSig, actualSig)) return null;

    const decoded = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as SessionPayload;
    if (!decoded.uid || typeof decoded.exp !== "number" || Date.now() > decoded.exp) {
      return null;
    }
    return decoded;
  } catch {
    return null;
  }
}

/** Constant-time HMAC-SHA256 verification for payment webhooks (Razorpay/Stripe). */
export function verifyHmacHex(rawPayload: string, providedHex: string, secret: string): boolean {
  if (!secret || !providedHex || !/^[0-9a-fA-F]{64}$/.test(providedHex)) return false;
  try {
    const expected = crypto.createHmac("sha256", secret).update(rawPayload).digest();
    const provided = Buffer.from(providedHex, "hex");
    if (expected.length !== 32 || provided.length !== 32) return false;
    return crypto.timingSafeEqual(expected, provided);
  } catch {
    return false;
  }
}

/** Stripe-style `t=...,v1=...` webhook header verification with replay window. */
export function verifyStripeSignature(
  rawBody: string,
  sigHeader: string,
  webhookSecret: string,
  toleranceSec = 300
): boolean {
  if (!sigHeader || !webhookSecret) return false;
  const parts = sigHeader.split(",");
  let timestamp = "";
  const signatures: string[] = [];
  for (const part of parts) {
    const [k, v] = part.trim().split("=");
    if (k === "t" && v) timestamp = v;
    if (k === "v1" && v) signatures.push(v);
  }
  const tsNum = Number(timestamp);
  if (!Number.isFinite(tsNum) || signatures.length === 0) return false;
  if (Math.abs(Date.now() / 1000 - tsNum) > toleranceSec) return false;

  const signedPayload = `${timestamp}.${rawBody}`;
  return signatures.some((sig) => verifyHmacHex(signedPayload, sig, webhookSecret));
}

export function generateId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(8).toString("hex")}`;
}
