import { z } from "zod";

export const symbolSchema = z
  .string()
  .trim()
  .min(1)
  .max(20)
  .regex(/^[A-Za-z0-9._\-^=]+$/, "Invalid ticker symbol format")
  .transform((s) => s.toUpperCase());

export const stanceSchema = z.enum(["BULL", "BEAR", "WATCH"]).nullable().default(null);

export const postMessageSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(600, "Keep messages under 600 characters"),
  stance: stanceSchema,
  replyToId: z.string().trim().min(3).max(64).optional(),
  priceSnapshot: z.number().finite().positive().optional(),
  authorName: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .regex(/^[A-Za-z0-9_.\- ]+$/, "Handle contains unsupported characters")
    .optional(),
  authorCountry: z
    .string()
    .trim()
    .min(2)
    .max(4)
    .regex(/^[A-Z]+$/)
    .optional(),
});

export const editMessageSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, "Message cannot be empty")
    .max(600, "Keep messages under 600 characters")
    .optional(),
  pinned: z.boolean().optional(),
});

export const typingSchema = z.object({
  isTyping: z.boolean(),
  handle: z
    .string()
    .trim()
    .min(2)
    .max(24)
    .regex(/^[A-Za-z0-9_.\- ]+$/)
    .optional(),
});

export const reactMessageSchema = z.object({
  messageId: z.string().trim().min(3).max(64),
  emoji: z.enum(["🚀", "🔥", "👍", "👀", "⚠️", "💯"]),
});

export const voteSentimentSchema = z.object({
  stance: z.enum(["BULL", "BEAR", "WATCH"]),
});

export const registerSchema = z.object({
  email: z.string().trim().email("Enter a valid email").max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(8, "Password must be at least 8 characters").max(128),
  handle: z
    .string()
    .trim()
    .min(2, "Handle needs at least 2 characters")
    .max(24, "Handle max 24 characters")
    .regex(/^[A-Za-z0-9_]+$/, "Use letters, numbers, or underscore for handle"),
  country: z.string().trim().min(2).max(4).regex(/^[A-Z]+$/).default("IN"),
});

export const loginSchema = z.object({
  email: z.string().trim().email("Enter a valid email").max(120).transform((e) => e.toLowerCase()),
  password: z.string().min(1, "Password is required").max(128),
});

export const watchlistToggleSchema = z.object({
  symbol: symbolSchema,
});

export const paperOrderSchema = z.object({
  symbol: symbolSchema,
  side: z.enum(["LONG", "SHORT"]),
  notionalUsd: z.number().finite().min(25, "Minimum paper trade is $25").max(50000, "Max paper trade is $50,000"),
});

export const closePaperOrderSchema = z.object({
  positionId: z.string().trim().min(3).max(64),
});

export const createCheckoutSchema = z.object({
  provider: z.enum(["STRIPE", "RAZORPAY"]),
  plan: z.enum(["PRO", "DESK"]),
});

export const verifyPaymentSchema = z.object({
  orderId: z.string().trim().min(3).max(80),
  providerPaymentId: z.string().trim().min(3).max(120),
  signature: z.string().trim().min(3).max(256),
});

export const storeSecretSchema = z.object({
  label: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Za-z0-9_.\- ]+$/),
  value: z.string().trim().min(4).max(512),
});

export function formatZodError(error: z.ZodError): string {
  const first = error.issues[0];
  if (!first) return "Invalid request payload";
  return `${first.path.join(".") || "input"}: ${first.message}`;
}
