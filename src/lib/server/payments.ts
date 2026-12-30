import crypto from "node:crypto";
import type { PaymentOrder } from "../core/types";
import { verifyHmacHex } from "./crypto";

/**
 * Server-owned pricing table — never trust prices or plans sent by the client.
 * Amounts are in smallest currency unit (USD cents for Stripe, INR paise for Razorpay).
 */
export const PLAN_PRICING: Record<
  "PRO" | "DESK",
  { USD: number; INR: number; label: string; summary: string }
> = {
  PRO: {
    USD: 900, // $9.00/mo
    INR: 49900, // ₹499/mo
    label: "TradePulse Pro",
    summary: "Faster AI alerts, custom watchlists, full Deep Math Lab export.",
  },
  DESK: {
    USD: 2900, // $29.00/mo
    INR: 149900, // ₹1,499/mo
    label: "TradePulse Quant Desk",
    summary: "API access, Rust low-latency feed slot, multi-room AI scanner.",
  },
};

export function isStripeConfigured(): boolean {
  return Boolean(process.env.STRIPE_SECRET_KEY?.trim() && process.env.STRIPE_WEBHOOK_SECRET?.trim());
}

export function isRazorpayConfigured(): boolean {
  return Boolean(
    process.env.RAZORPAY_KEY_ID?.trim() &&
      process.env.RAZORPAY_KEY_SECRET?.trim() &&
      process.env.RAZORPAY_WEBHOOK_SECRET?.trim()
  );
}

/**
 * Creates a provider order ID. Uses real Stripe / Razorpay APIs when keys are
 * configured, otherwise clearly flags `testMode: true` for local verification.
 */
export async function createProviderOrder(params: {
  provider: "STRIPE" | "RAZORPAY";
  plan: "PRO" | "DESK";
  internalOrderId: string;
}): Promise<{ providerOrderId: string; amount: number; currency: "USD" | "INR"; testMode: boolean }> {
  const { provider, plan, internalOrderId } = params;
  const pricing = PLAN_PRICING[plan];

  if (provider === "RAZORPAY") {
    const amount = pricing.INR;
    const keyId = process.env.RAZORPAY_KEY_ID?.trim();
    const keySecret = process.env.RAZORPAY_KEY_SECRET?.trim();
    if (keyId && keySecret) {
      const basicAuth = Buffer.from(`${keyId}:${keySecret}`).toString("base64");
      const res = await fetch("https://api.razorpay.com/v1/orders", {
        method: "POST",
        headers: {
          Authorization: `Basic ${basicAuth}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          amount,
          currency: "INR",
          receipt: internalOrderId,
          notes: { plan, internalOrderId },
        }),
      });
      if (res.ok) {
        const json = (await res.json()) as { id?: string };
        if (json.id) {
          return { providerOrderId: json.id, amount, currency: "INR", testMode: false };
        }
      }
    }
    return {
      providerOrderId: `order_demo_${crypto.randomBytes(6).toString("hex")}`,
      amount,
      currency: "INR",
      testMode: true,
    };
  }

  // Stripe (global USD)
  const amount = pricing.USD;
  const stripeKey = process.env.STRIPE_SECRET_KEY?.trim();
  if (stripeKey) {
    const body = new URLSearchParams({
      amount: String(amount),
      currency: "usd",
      "metadata[internalOrderId]": internalOrderId,
      "metadata[plan]": plan,
    });
    const res = await fetch("https://api.stripe.com/v1/payment_intents", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${stripeKey}`,
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: body.toString(),
    });
    if (res.ok) {
      const json = (await res.json()) as { id?: string };
      if (json.id) {
        return { providerOrderId: json.id, amount, currency: "USD", testMode: false };
      }
    }
  }

  return {
    providerOrderId: `pi_demo_${crypto.randomBytes(6).toString("hex")}`,
    amount,
    currency: "USD",
    testMode: true,
  };
}

/**
 * Generates a test-only demo signature so local checkout verification can run
 * the exact same constant-time HMAC verification path end-to-end.
 */
export function signDemoCheckout(order: PaymentOrder, providerPaymentId: string): string {
  const secret =
    order.provider === "RAZORPAY"
      ? process.env.RAZORPAY_KEY_SECRET?.trim() || "local_demo_razorpay_hmac_key"
      : process.env.STRIPE_WEBHOOK_SECRET?.trim() || "local_demo_stripe_hmac_key";
  return crypto
    .createHmac("sha256", secret)
    .update(`${order.providerOrderId}|${providerPaymentId}`)
    .digest("hex");
}

/**
 * Verifies a payment confirmation against the stored order record using
 * constant-time HMAC-SHA256 verification.
 */
export function verifyOrderPaymentSignature(
  order: PaymentOrder,
  providerPaymentId: string,
  signature: string
): boolean {
  const payload = `${order.providerOrderId}|${providerPaymentId}`;
  if (order.testMode) {
    const secret =
      order.provider === "RAZORPAY"
        ? process.env.RAZORPAY_KEY_SECRET?.trim() || "local_demo_razorpay_hmac_key"
        : process.env.STRIPE_WEBHOOK_SECRET?.trim() || "local_demo_stripe_hmac_key";
    return verifyHmacHex(payload, signature, secret);
  }
  const prodSecret =
    order.provider === "RAZORPAY"
      ? process.env.RAZORPAY_KEY_SECRET?.trim()
      : process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!prodSecret) return false;
  return verifyHmacHex(payload, signature, prodSecret);
}
