import { verifyHmacHex } from "@/lib/server/crypto";
import { errJson, okJson } from "@/lib/server/http";
import { dbRepo } from "@/lib/server/repository";

export async function POST(req: Request) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET?.trim();
  if (!secret) {
    return errJson("WEBHOOK_NOT_CONFIGURED", "Razorpay webhook secret is not configured.", 503);
  }

  const rawBody = await req.text();
  const signature = req.headers.get("x-razorpay-signature") ?? "";
  if (!verifyHmacHex(rawBody, signature, secret)) {
    return errJson("INVALID_SIGNATURE", "Invalid Razorpay HMAC signature.", 400);
  }

  try {
    const event = JSON.parse(rawBody) as {
      event?: string;
      payload?: { payment?: { entity?: { id?: string; order_id?: string } } };
    };
    if (event.event === "payment.captured") {
      const entity = event.payload?.payment?.entity;
      if (entity?.order_id && entity?.id) {
        const order = await dbRepo.findOrderByProviderId(entity.order_id);
        if (order) {
          await dbRepo.markOrderPaid(order.id, entity.id);
        }
      }
    }
    return okJson({ received: true });
  } catch {
    return errJson("BAD_WEBHOOK_PAYLOAD", "Unable to parse webhook event.", 400);
  }
}
