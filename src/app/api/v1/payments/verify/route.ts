import { getSessionUser } from "@/lib/server/auth";
import { errJson, okJson, safeReadJson } from "@/lib/server/http";
import { verifyOrderPaymentSignature } from "@/lib/server/payments";
import { dbRepo } from "@/lib/server/repository";
import { formatZodError, verifyPaymentSchema } from "@/lib/server/validation";

export async function POST(req: Request) {
  const user = await getSessionUser(req);
  if (!user) return errJson("UNAUTHORIZED", "Authentication required.", 401);

  let body: unknown;
  try {
    body = await safeReadJson(req, 2048);
  } catch {
    return errJson("BAD_REQUEST", "Invalid JSON payload.", 400);
  }

  const parsed = verifyPaymentSchema.safeParse(body);
  if (!parsed.success) return errJson("VALIDATION_ERROR", formatZodError(parsed.error), 400);

  const order = await dbRepo.findOrderById(parsed.data.orderId);
  if (!order || order.userId !== user.id) {
    return errJson("ORDER_NOT_FOUND", "Payment order not found.", 404);
  }
  if (order.status === "PAID") {
    const existingUser = await dbRepo.findUserById(user.id);
    return okJson({ order, user: existingUser ? dbRepo.sanitizeUser(existingUser) : user });
  }

  const valid = verifyOrderPaymentSignature(order, parsed.data.providerPaymentId, parsed.data.signature);
  if (!valid) {
    return errJson("INVALID_SIGNATURE", "Server HMAC payment verification failed.", 400);
  }

  const updatedOrder = await dbRepo.markOrderPaid(order.id, parsed.data.providerPaymentId);
  const updatedUser = await dbRepo.findUserById(user.id);
  return okJson({
    order: updatedOrder,
    user: updatedUser ? dbRepo.sanitizeUser(updatedUser) : user,
  });
}
