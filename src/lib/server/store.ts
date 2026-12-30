import fs from "node:fs";
import path from "node:path";
import type {
  ChatMessage,
  ChatStance,
  PaperPosition,
  PaymentOrder,
  SentimentVoteSummary,
  UserProfile,
} from "../core/types";
import { decryptSecret, encryptSecret, generateId } from "./crypto";
import { isSupabaseRealtimeConfigured } from "./realtime";

interface StoredUser extends UserProfile {
  passwordHash: string;
}

interface StoredSecret {
  id: string;
  userId: string;
  label: string;
  encryptedValue: string;
  maskedHint: string;
  createdAt: number;
}

interface DatabaseSchema {
  version: number;
  users: StoredUser[];
  messages: Record<string, ChatMessage[]>;
  votes: Record<string, Record<string, ChatStance>>; // symbol -> voterKey -> stance
  paperPositions: Record<string, PaperPosition[]>;
  orders: PaymentOrder[];
  secrets: StoredSecret[];
}

const DATA_DIR = path.join(process.cwd(), ".local-data");
const DB_FILE = path.join(DATA_DIR, "tradepulse-db.json");

function createCleanDb(): DatabaseSchema {
  // ZERO fake seeded messages, ZERO fake bot accounts, ZERO fake votes!
  return {
    version: 2,
    users: [],
    messages: {},
    votes: {},
    paperPositions: {},
    orders: [],
    secrets: [],
  };
}

/**
 * Strips any legacy fake COMMUNITY_BOT messages or seed_* votes when migrating
 * an existing `.local-data/tradepulse-db.json` file.
 */
function stripFakeData(db: DatabaseSchema): DatabaseSchema {
  const cleanMessages: Record<string, ChatMessage[]> = {};
  for (const [sym, list] of Object.entries(db.messages ?? {})) {
    const real = list.filter(
      (m) => m.authorType !== "COMMUNITY_BOT" && !m.id.startsWith("msg_seed_")
    );
    if (real.length > 0) cleanMessages[sym] = real;
  }

  const cleanVotes: Record<string, Record<string, ChatStance>> = {};
  for (const [sym, voterMap] of Object.entries(db.votes ?? {})) {
    const realMap: Record<string, ChatStance> = {};
    for (const [k, v] of Object.entries(voterMap)) {
      if (!k.startsWith("seed_")) realMap[k] = v;
    }
    if (Object.keys(realMap).length > 0) cleanVotes[sym] = realMap;
  }

  return {
    ...db,
    version: 2,
    messages: cleanMessages,
    votes: cleanVotes,
  };
}

/**
 * Real persistent local atomic JSON store with seamless swap readiness for
 * Supabase PostgreSQL (`supabase/migrations/0001_initial_schema.sql`).
 */
class LocalDataStore {
  private db: DatabaseSchema;

  constructor() {
    this.db = this.load();
  }

  private load(): DatabaseSchema {
    try {
      if (fs.existsSync(DB_FILE)) {
        const raw = fs.readFileSync(DB_FILE, "utf8");
        const parsed = JSON.parse(raw) as DatabaseSchema;
        if (parsed && parsed.messages) {
          const cleaned = stripFakeData(parsed);
          if (parsed.version !== 2) {
            this.persist(cleaned);
          }
          return cleaned;
        }
      }
    } catch {
      // Recover cleanly with empty real database
    }
    const fresh = createCleanDb();
    this.persist(fresh);
    return fresh;
  }

  private persist(nextDb: DatabaseSchema = this.db): void {
    try {
      if (!fs.existsSync(DATA_DIR)) {
        fs.mkdirSync(DATA_DIR, { recursive: true });
      }
      const tmp = `${DB_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(nextDb, null, 2), "utf8");
      fs.renameSync(tmp, DB_FILE);
    } catch {
      // Keep running in-memory if filesystem is read-only
    }
  }

  /** Projects reactions cleanly for a specific viewer (`reactedByMe` without leaking raw userIds). */
  private projectMessage(msg: ChatMessage, viewerKey?: string): ChatMessage {
    return {
      ...msg,
      reactions: (msg.reactions ?? []).map((r) => {
        const ids = r.userIds ?? [];
        return {
          emoji: r.emoji,
          count: ids.length > 0 ? ids.length : r.count,
          reactedByMe: viewerKey ? ids.includes(viewerKey) : false,
        };
      }),
    };
  }

  // --- Messages ---
  getMessages(symbol: string, limit = 120, viewerKey?: string): ChatMessage[] {
    const key = symbol.toUpperCase();
    const list = this.db.messages[key] ?? [];
    return list.slice(-limit).map((m) => this.projectMessage(m, viewerKey));
  }

  findMessage(symbol: string, messageId: string): ChatMessage | undefined {
    const list = this.db.messages[symbol.toUpperCase()] ?? [];
    return list.find((m) => m.id === messageId);
  }

  addMessage(msg: ChatMessage, viewerKey?: string): ChatMessage {
    const key = msg.symbol.toUpperCase();
    if (!this.db.messages[key]) this.db.messages[key] = [];
    this.db.messages[key].push(msg);
    if (this.db.messages[key].length > 250) {
      this.db.messages[key].splice(0, this.db.messages[key].length - 250);
    }
    this.persist();
    return this.projectMessage(msg, viewerKey);
  }

  editMessage(
    symbol: string,
    messageId: string,
    actorKey: string,
    newText: string
  ): { status: "OK"; message: ChatMessage } | { status: "NOT_FOUND" | "FORBIDDEN" } {
    const list = this.db.messages[symbol.toUpperCase()];
    const msg = list?.find((m) => m.id === messageId);
    if (!msg) return { status: "NOT_FOUND" };
    if (msg.authorId !== actorKey) return { status: "FORBIDDEN" };

    msg.text = newText;
    msg.editedAt = Date.now();
    this.persist();
    return { status: "OK", message: this.projectMessage(msg, actorKey) };
  }

  setPinned(symbol: string, messageId: string, pinned: boolean, viewerKey?: string): ChatMessage | null {
    const list = this.db.messages[symbol.toUpperCase()];
    const msg = list?.find((m) => m.id === messageId);
    if (!msg) return null;
    msg.pinned = pinned;
    this.persist();
    return this.projectMessage(msg, viewerKey);
  }

  deleteMessage(
    symbol: string,
    messageId: string,
    actorKey: string
  ): { status: "OK" } | { status: "NOT_FOUND" | "FORBIDDEN" } {
    const key = symbol.toUpperCase();
    const list = this.db.messages[key];
    if (!list) return { status: "NOT_FOUND" };
    const idx = list.findIndex((m) => m.id === messageId);
    if (idx === -1) return { status: "NOT_FOUND" };
    if (list[idx]?.authorId !== actorKey) return { status: "FORBIDDEN" };

    list.splice(idx, 1);
    this.persist();
    return { status: "OK" };
  }

  toggleReactionByActor(
    symbol: string,
    messageId: string,
    actorKey: string,
    emoji: string
  ): ChatMessage | null {
    const key = symbol.toUpperCase();
    const list = this.db.messages[key];
    if (!list) return null;
    const msg = list.find((m) => m.id === messageId);
    if (!msg) return null;

    let entry = msg.reactions.find((r) => r.emoji === emoji);
    if (!entry) {
      entry = { emoji, count: 0, userIds: [] };
      msg.reactions.push(entry);
    }
    const ids = new Set(entry.userIds ?? []);
    if (ids.has(actorKey)) {
      ids.delete(actorKey);
    } else {
      ids.add(actorKey);
    }
    entry.userIds = Array.from(ids);
    entry.count = entry.userIds.length;
    msg.reactions = msg.reactions.filter((r) => (r.userIds?.length ?? r.count) > 0);
    this.persist();
    return this.projectMessage(msg, actorKey);
  }

  /** Legacy wrapper kept for safety. */
  toggleReaction(symbol: string, messageId: string, emoji: string): ChatMessage | null {
    return this.toggleReactionByActor(symbol, messageId, "anon", emoji);
  }

  // --- Sentiment Poll (100% REAL votes only!) ---
  getSentiment(symbol: string, voterKey?: string): SentimentVoteSummary {
    const key = symbol.toUpperCase();
    const map = this.db.votes[key] ?? {};
    let bullCount = 0;
    let bearCount = 0;
    let watchCount = 0;
    for (const v of Object.values(map)) {
      if (v === "BULL") bullCount++;
      else if (v === "BEAR") bearCount++;
      else if (v === "WATCH") watchCount++;
    }
    return {
      symbol: key,
      bullCount,
      bearCount,
      watchCount,
      myVote: voterKey ? map[voterKey] ?? null : null,
    };
  }

  castSentimentVote(
    symbol: string,
    voterKey: string,
    stance: "BULL" | "BEAR" | "WATCH"
  ): SentimentVoteSummary {
    const key = symbol.toUpperCase();
    if (!this.db.votes[key]) this.db.votes[key] = {};
    this.db.votes[key][voterKey] = stance;
    this.persist();
    return this.getSentiment(key, voterKey);
  }

  // --- Users ---
  findUserByEmail(email: string): StoredUser | undefined {
    return this.db.users.find((u) => u.email === email.toLowerCase());
  }

  findUserById(id: string): StoredUser | undefined {
    return this.db.users.find((u) => u.id === id);
  }

  createUser(params: {
    email: string;
    passwordHash: string;
    handle: string;
    country: string;
  }): UserProfile {
    const user: StoredUser = {
      id: generateId("usr"),
      email: params.email.toLowerCase(),
      passwordHash: params.passwordHash,
      handle: params.handle,
      country: params.country,
      plan: "FREE",
      paperBalance: 25_000,
      watchlist: ["BTC-USD", "RELIANCE.NS", "AAPL"],
      createdAt: Date.now(),
    };
    this.db.users.push(user);
    this.persist();
    return this.sanitizeUser(user);
  }

  sanitizeUser(user: StoredUser): UserProfile {
    return {
      id: user.id,
      email: user.email,
      handle: user.handle,
      country: user.country,
      plan: user.plan,
      paperBalance: user.paperBalance,
      watchlist: [...user.watchlist],
      createdAt: user.createdAt,
    };
  }

  toggleWatchlist(userId: string, symbol: string): UserProfile | null {
    const user = this.findUserById(userId);
    if (!user) return null;
    const norm = symbol.toUpperCase();
    if (user.watchlist.includes(norm)) {
      user.watchlist = user.watchlist.filter((s) => s !== norm);
    } else if (user.watchlist.length < 30) {
      user.watchlist.push(norm);
    }
    this.persist();
    return this.sanitizeUser(user);
  }

  upgradeUserPlan(userId: string, plan: "PRO" | "DESK"): UserProfile | null {
    const user = this.findUserById(userId);
    if (!user) return null;
    user.plan = plan;
    this.persist();
    return this.sanitizeUser(user);
  }

  // --- Paper Positions (legacy API kept intact) ---
  getPaperPositions(ownerKey: string): PaperPosition[] {
    return this.db.paperPositions[ownerKey] ?? [];
  }

  openPaperPosition(ownerKey: string, pos: PaperPosition): PaperPosition {
    if (!this.db.paperPositions[ownerKey]) this.db.paperPositions[ownerKey] = [];
    this.db.paperPositions[ownerKey].unshift(pos);
    this.persist();
    return pos;
  }

  closePaperPosition(ownerKey: string, positionId: string, exitPrice: number): PaperPosition | null {
    const list = this.db.paperPositions[ownerKey];
    const pos = list?.find((p) => p.id === positionId && p.status === "OPEN");
    if (!pos) return null;
    const dir = pos.side === "LONG" ? 1 : -1;
    pos.status = "CLOSED";
    pos.exitPrice = exitPrice;
    pos.closedAt = Date.now();
    pos.realizedPnl = Math.round((exitPrice - pos.entryPrice) * pos.quantity * dir * 100) / 100;
    this.persist();
    return pos;
  }

  // --- Orders & Encrypted Secrets ---
  createOrder(order: PaymentOrder): PaymentOrder {
    this.db.orders.unshift(order);
    this.persist();
    return order;
  }

  findOrderById(orderId: string): PaymentOrder | undefined {
    return this.db.orders.find((o) => o.id === orderId);
  }

  findOrderByProviderId(providerOrderId: string): PaymentOrder | undefined {
    return this.db.orders.find((o) => o.providerOrderId === providerOrderId);
  }

  markOrderPaid(orderId: string, providerPaymentId: string): PaymentOrder | null {
    const order = this.findOrderById(orderId);
    if (!order) return null;
    order.status = "PAID";
    order.providerPaymentId = providerPaymentId;
    order.updatedAt = Date.now();
    this.upgradeUserPlan(order.userId, order.plan);
    this.persist();
    return order;
  }

  saveUserSecret(userId: string, label: string, plaintext: string) {
    const record: StoredSecret = {
      id: generateId("sec"),
      userId,
      label,
      encryptedValue: encryptSecret(plaintext),
      maskedHint: `••••••${plaintext.slice(-4)}`,
      createdAt: Date.now(),
    };
    this.db.secrets = this.db.secrets.filter((s) => !(s.userId === userId && s.label === label));
    this.db.secrets.unshift(record);
    this.persist();
    return { id: record.id, label: record.label, maskedHint: record.maskedHint, createdAt: record.createdAt };
  }

  listUserSecrets(userId: string) {
    return this.db.secrets
      .filter((s) => s.userId === userId)
      .map((s) => ({ id: s.id, label: s.label, maskedHint: s.maskedHint, createdAt: s.createdAt }));
  }

  readUserSecretPlaintext(userId: string, secretId: string): string | null {
    const rec = this.db.secrets.find((s) => s.id === secretId && s.userId === userId);
    return rec ? decryptSecret(rec.encryptedValue) : null;
  }
}

export function getBackendIntegrationStatus() {
  return {
    database: process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ? "SUPABASE_POSTGRES" : "LOCAL_ATOMIC_JSON",
    realtime: isSupabaseRealtimeConfigured() ? "SUPABASE_REALTIME" : "SSE_STREAM",
    auth: process.env.SUPABASE_URL?.trim() ? "SUPABASE_AUTH_READY" : "LOCAL_SCRYPT_COOKIE",
    rateLimiter: process.env.UPSTASH_REDIS_REST_URL?.trim() ? "UPSTASH_REDIS" : "MEMORY_SLIDING_WINDOW",
    storage: process.env.R2_BUCKET_NAME?.trim() ? "CLOUDFLARE_R2" : "LOCAL_FALLBACK",
    marketFeed: "BINANCE_AND_YAHOO_LIVE",
    aiCopilot: process.env.GEMINI_API_KEY?.trim() ? "GEMINI_GROUNDED" : "LOCAL_QUANT_AI",
    quantEngine: process.env.QUANT_ENGINE_RUST_URL?.trim() ? "RUST_AXUM" : "LOCAL_TYPESCRIPT",
    payments: {
      stripe: Boolean(process.env.STRIPE_SECRET_KEY?.trim()),
      razorpay: Boolean(process.env.RAZORPAY_KEY_ID?.trim() && process.env.RAZORPAY_KEY_SECRET?.trim()),
    },
  };
}

const g = globalThis as unknown as { __tpStoreV2?: LocalDataStore };
export const dataStore = g.__tpStoreV2 ?? new LocalDataStore();
if (process.env.NODE_ENV !== "production") {
  g.__tpStoreV2 = dataStore;
}
