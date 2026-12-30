import { getSessionUser } from "@/lib/server/auth";
import { generateId } from "@/lib/server/crypto";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { createProviderOrder, PLAN_PRICING, signDemoCheckout } from "@/lib/server/payments";
import { checkRateLimit } from "@/lib/server/rate-limit";
import { dbRepo } from "@/lib/server/repository";
import { createCheckoutSchema, formatZodError } from "@/lib/server/validation";
import type { PaymentOrder } from "@/lib/core/types";

export async function POST(req: Request) {
  const user = await getSessionUser(req);
  if (!user) return errJson("UNAUTHORIZED", "Sign in before upgrading a plan.", 401);

  const rl = await checkRateLimit({ key: `checkout:${user.id}`, limit: 12, windowSec: 300 });
  if (!rl.allowed) return errJson("RATE_LIMITED", "Too many checkout requests.", 429, rl);

  let body: unknown;
  try {
    body = await safeReadJson(req, 1024);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400, rl);
  }
  const parsed = createCheckoutSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400, rl);

  const orderId = generateId("ord");
  const created = await createProviderOrder({
    provider: parsed.data.provider,
    plan: parsed.data.plan,
    internalOrderId: orderId,
  });

  const order: PaymentOrder = {
    id: orderId,
    userId: user.id,
    provider: parsed.data.provider,
    plan: parsed.data.plan,
    amount: created.amount,
    currency: created.currency,
    status: "CREATED",
    providerOrderId: created.providerOrderId,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    testMode: created.testMode,
  };
  await dbRepo.createOrder(order);

  // In test mode only, provide demo payment proof so local HMAC verification can be exercised.
  const demoConfirm = order.testMode
    ? {
        providerPaymentId: `pay_demo_${order.id.slice(-8)}`,
        signature: signDemoCheckout(order, `pay_demo_${order.id.slice(-8)}`),
      }
    : undefined;

  return okJson(
    {
      order,
      planInfo: PLAN_PRICING[order.plan],
      demoConfirm,
    },
    { status: 201, rateLimit: rl }
  );
}
