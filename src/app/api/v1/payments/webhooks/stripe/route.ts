import { verifyStripeSignature } from "@/lib/server/crypto";
import { errJson, okJson } from "@/lib/server/http";
import { dbRepo } from "@/lib/server/repository";

export async function POST(req: Request) {
  const secret = process.env.STRIPE_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return errJson("WEBHOOK_NOT_CONFIGURED", "Stripe webhook secret is not configured.", 503);
  }

  const rawBody = await req.text();
  const sigHeader = req.headers.get("stripe-signature") ?? "";
  if (!verifyStripeSignature(rawBody, sigHeader, secret)) {
    return errJson("INVALID_SIGNATURE", "Invalid Stripe webhook signature.", 400);
  }

  try {
    const event = JSON.parse(rawBody) as {
      type?: string;
      data?: { object?: { id?: string; metadata?: { internalOrderId?: string } } };
    };
    if (event.type === "payment_intent.succeeded") {
      const obj = event.data?.object;
      const internalOrderId = obj?.metadata?.internalOrderId;
      if (internalOrderId && obj?.id) {
        await dbRepo.markOrderPaid(internalOrderId, obj.id);
      }
    }
    return okJson({ received: true });
  } catch {
    return errJson("BAD_WEBHOOK_PAYLOAD", "Unable to parse webhook event.", 400);
  }
}
