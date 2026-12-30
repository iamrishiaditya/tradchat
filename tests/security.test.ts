import assert from "node:assert/strict";
import { describe, it } from "node:test";
import crypto from "node:crypto";
import {
  decryptSecret,
  encryptSecret,
  hashPassword,
  signSessionToken,
  verifyHmacHex,
  verifyPassword,
  verifySessionToken,
  verifyStripeSignature,
} from "../src/lib/server/crypto";
import { getPublicRealtimeConfig } from "../src/lib/server/realtime";

describe("TradePulse Security Primitives", () => {
  it("hashes and verifies passwords via scrypt + timingSafeEqual", () => {
    const hash = hashPassword("StrongPass!2026");
    assert.ok(hash.startsWith("scrypt:"));
    assert.equal(verifyPassword("StrongPass!2026", hash), true);
    assert.equal(verifyPassword("WrongPassword", hash), false);
    assert.equal(verifyPassword("StrongPass!2026", "scrypt:bad:format"), false);
  });

  it("encrypts and decrypts user secrets via AES-256-GCM", () => {
    const secret = "broker_live_key_9f8e7d6c5b4a";
    const enc1 = encryptSecret(secret);
    const enc2 = encryptSecret(secret);
    assert.notEqual(enc1, enc2, "Fresh IV must produce distinct ciphertexts");
    assert.ok(enc1.startsWith("v1:"));
    assert.equal(decryptSecret(enc1), secret);
    assert.equal(decryptSecret(enc2), secret);
  });

  it("signs and verifies HMAC session tokens and rejects tampering", () => {
    const token = signSessionToken({
      uid: "usr_test123",
      email: "trader@example.com",
      handle: "test_trader",
    });
    const decoded = verifySessionToken(token);
    assert.ok(decoded);
    assert.equal(decoded.uid, "usr_test123");
    assert.equal(verifySessionToken(`${token}x`), null);
  });

  it("verifies Razorpay HMAC-SHA256 and Stripe replay-protected signatures", () => {
    const raw = '{"event":"payment.captured"}';
    const key = "whsec_test_secret";
    const sig = crypto.createHmac("sha256", key).update(raw).digest("hex");
    assert.equal(verifyHmacHex(raw, sig, key), true);
    assert.equal(verifyHmacHex(raw, sig, "wrong_secret"), false);

    const ts = Math.floor(Date.now() / 1000);
    const stripeSig = crypto.createHmac("sha256", key).update(`${ts}.${raw}`).digest("hex");
    assert.equal(verifyStripeSignature(raw, `t=${ts},v1=${stripeSig}`, key), true);
    const oldTs = ts - 1000;
    const oldSig = crypto.createHmac("sha256", key).update(`${oldTs}.${raw}`).digest("hex");
    assert.equal(verifyStripeSignature(raw, `t=${oldTs},v1=${oldSig}`, key, 300), false);
  });

  it("never exposes a Supabase service_role or sb_secret key as public realtime config", () => {
    const prevUrl = process.env.SUPABASE_URL;
    const prevAnon = process.env.SUPABASE_ANON_KEY;
    const prevSrv = process.env.SUPABASE_SERVICE_ROLE_KEY;
    try {
      const fakeServiceJwt = [
        Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
        Buffer.from(JSON.stringify({ role: "service_role" })).toString("base64url"),
        "sig",
      ].join(".");
      process.env.SUPABASE_URL = "https://example.supabase.co";
      process.env.SUPABASE_SERVICE_ROLE_KEY = "srv_test";
      process.env.SUPABASE_ANON_KEY = fakeServiceJwt;
      assert.equal(getPublicRealtimeConfig().provider, "SSE");

      process.env.SUPABASE_ANON_KEY = "sb_secret_oops";
      assert.equal(getPublicRealtimeConfig().provider, "SSE");

      const fakeAnonJwt = [
        Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url"),
        Buffer.from(JSON.stringify({ role: "anon" })).toString("base64url"),
        "sig",
      ].join(".");
      process.env.SUPABASE_ANON_KEY = fakeAnonJwt;
      const cfg = getPublicRealtimeConfig();
      assert.equal(cfg.provider, "SUPABASE_REALTIME");
    } finally {
      if (prevUrl === undefined) delete process.env.SUPABASE_URL;
      else process.env.SUPABASE_URL = prevUrl;
      if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
      else process.env.SUPABASE_ANON_KEY = prevAnon;
      if (prevSrv === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
      else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSrv;
    }
  });
});
