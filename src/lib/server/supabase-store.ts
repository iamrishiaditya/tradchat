import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type {
  ChatMessage,
  ChatReaction,
  ChatStance,
  PaymentOrder,
  SentimentVoteSummary,
  UserProfile,
} from "../core/types";
import { decryptSecret, encryptSecret, generateId } from "./crypto";

export interface StoredUserRecord extends UserProfile {
  passwordHash: string;
}

interface MessageRow {
  id: string;
  room_symbol: string;
  author_type: ChatMessage["authorType"];
  author_id: string;
  author_name: string;
  author_badge: string | null;
  author_country: string | null;
  stance: ChatStance;
  body: string;
  reply_to: ChatMessage["replyTo"] | null;
  price_snapshot: number | string | null;
  pinned: boolean;
  edited_at: string | null;
  ai_meta: ChatMessage["aiMeta"] | null;
  reactions: ChatReaction[] | null;
  created_at: string;
}

interface ProfileRow {
  id: string;
  email: string;
  password_hash: string;
  handle: string;
  country: string;
  plan: UserProfile["plan"];
  paper_balance: number | string;
  watchlist: string[] | null;
  created_at: string;
}

interface OrderRow {
  id: string;
  user_id: string;
  provider: PaymentOrder["provider"];
  plan: PaymentOrder["plan"];
  amount: number;
  currency: PaymentOrder["currency"];
  status: PaymentOrder["status"];
  provider_order_id: string;
  provider_payment_id: string | null;
  test_mode: boolean;
  created_at: string;
  updated_at: string;
}

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  );
}

let cachedClient: SupabaseClient | null = null;
function getClient(): SupabaseClient {
  if (cachedClient) return cachedClient;
  const url = process.env.SUPABASE_URL?.trim() ?? "";
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim() ?? "";
  cachedClient = createClient(url, serviceKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  return cachedClient;
}

function projectRow(row: MessageRow, viewerKey?: string): ChatMessage {
  const reactions = (row.reactions ?? []).map((r) => {
    const ids = r.userIds ?? [];
    return {
      emoji: r.emoji,
      count: ids.length > 0 ? ids.length : r.count,
      reactedByMe: viewerKey ? ids.includes(viewerKey) : false,
    };
  });
  return {
    id: row.id,
    symbol: row.room_symbol,
    authorType: row.author_type,
    authorId: row.author_id,
    authorName: row.author_name,
    authorBadge: row.author_badge ?? undefined,
    authorCountry: row.author_country ?? undefined,
    stance: row.stance,
    text: row.body,
    createdAt: Date.parse(row.created_at) || Date.now(),
    editedAt: row.edited_at ? Date.parse(row.edited_at) : undefined,
    pinned: Boolean(row.pinned),
    replyTo: row.reply_to ?? undefined,
    priceSnapshot:
      row.price_snapshot !== null && row.price_snapshot !== undefined
        ? Number(row.price_snapshot)
        : undefined,
    aiMeta: row.ai_meta ?? undefined,
    reactions,
  };
}

function mapProfile(row: ProfileRow): StoredUserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    handle: row.handle,
    country: row.country,
    plan: row.plan,
    paperBalance: Number(row.paper_balance ?? 25000),
    watchlist: row.watchlist ?? [],
    createdAt: Date.parse(row.created_at) || Date.now(),
  };
}

function mapOrder(row: OrderRow): PaymentOrder {
  return {
    id: row.id,
    userId: row.user_id,
    provider: row.provider,
    plan: row.plan,
    amount: row.amount,
    currency: row.currency,
    status: row.status,
    providerOrderId: row.provider_order_id,
    providerPaymentId: row.provider_payment_id ?? undefined,
    testMode: row.test_mode,
    createdAt: Date.parse(row.created_at) || Date.now(),
    updatedAt: Date.parse(row.updated_at) || Date.now(),
  };
}

/**
 * Production Supabase PostgreSQL adapter (server-side service_role ONLY).
 * Zero browser direct writes; strict RLS protects every table.
 */
export const supabaseStore = {
  async ping(): Promise<boolean> {
    if (!isSupabaseConfigured()) return false;
    try {
      const { error } = await getClient()
        .from("chat_messages")
        .select("id")
        .limit(1);
      return !error;
    } catch {
      return false;
    }
  },

  async pruneOldMessages(keepPerRoom = 250): Promise<number> {
    const { data, error } = await getClient().rpc("prune_old_chat_messages", {
      keep_per_room: keepPerRoom,
    });
    if (error) return 0;
    return typeof data === "number" ? data : 0;
  },

  async getMessages(symbol: string, limit = 120, viewerKey?: string): Promise<ChatMessage[]> {
    const { data, error } = await getClient()
      .from("chat_messages")
      .select("*")
      .eq("room_symbol", symbol.toUpperCase())
      .order("created_at", { ascending: false })
      .limit(limit);
    if (error || !data) return [];
    return (data as MessageRow[]).reverse().map((r) => projectRow(r, viewerKey));
  },

  async findMessage(symbol: string, messageId: string): Promise<ChatMessage | undefined> {
    const { data, error } = await getClient()
      .from("chat_messages")
      .select("*")
      .eq("room_symbol", symbol.toUpperCase())
      .eq("id", messageId)
      .maybeSingle();
    if (error || !data) return undefined;
    return projectRow(data as MessageRow);
  },

  async addMessage(msg: ChatMessage, viewerKey?: string): Promise<ChatMessage> {
    const payload = {
      id: msg.id,
      room_symbol: msg.symbol.toUpperCase(),
      author_type: msg.authorType,
      author_id: msg.authorId,
      author_name: msg.authorName,
      author_badge: msg.authorBadge ?? null,
      author_country: msg.authorCountry ?? null,
      stance: msg.stance,
      body: msg.text,
      reply_to: msg.replyTo ?? null,
      price_snapshot: msg.priceSnapshot ?? null,
      pinned: Boolean(msg.pinned),
      ai_meta: msg.aiMeta ?? null,
      reactions: msg.reactions ?? [],
      created_at: new Date(msg.createdAt).toISOString(),
    };
    const { data, error } = await getClient()
      .from("chat_messages")
      .insert(payload)
      .select("*")
      .single();
    if (error || !data) {
      throw new Error(`Supabase insert failed: ${error?.message ?? "unknown"}`);
    }
    return projectRow(data as MessageRow, viewerKey);
  },

  async editMessage(
    symbol: string,
    messageId: string,
    actorKey: string,
    newText: string
  ): Promise<{ status: "OK"; message: ChatMessage } | { status: "NOT_FOUND" | "FORBIDDEN" }> {
    const existing = await this.findMessage(symbol, messageId);
    if (!existing) return { status: "NOT_FOUND" };
    if (existing.authorId !== actorKey) return { status: "FORBIDDEN" };

    const { data, error } = await getClient()
      .from("chat_messages")
      .update({ body: newText, edited_at: new Date().toISOString() })
      .eq("room_symbol", symbol.toUpperCase())
      .eq("id", messageId)
      .eq("author_id", actorKey)
      .select("*")
      .single();
    if (error || !data) return { status: "NOT_FOUND" };
    return { status: "OK", message: projectRow(data as MessageRow, actorKey) };
  },

  async setPinned(symbol: string, messageId: string, pinned: boolean, viewerKey?: string): Promise<ChatMessage | null> {
    const { data, error } = await getClient()
      .from("chat_messages")
      .update({ pinned })
      .eq("room_symbol", symbol.toUpperCase())
      .eq("id", messageId)
      .select("*")
      .maybeSingle();
    if (error || !data) return null;
    return projectRow(data as MessageRow, viewerKey);
  },

  async deleteMessage(
    symbol: string,
    messageId: string,
    actorKey: string
  ): Promise<{ status: "OK" } | { status: "NOT_FOUND" | "FORBIDDEN" }> {
    const existing = await this.findMessage(symbol, messageId);
    if (!existing) return { status: "NOT_FOUND" };
    if (existing.authorId !== actorKey) return { status: "FORBIDDEN" };

    const { error } = await getClient()
      .from("chat_messages")
      .delete()
      .eq("room_symbol", symbol.toUpperCase())
      .eq("id", messageId)
      .eq("author_id", actorKey);
    if (error) return { status: "NOT_FOUND" };
    return { status: "OK" };
  },

  async toggleReactionByActor(
    symbol: string,
    messageId: string,
    actorKey: string,
    emoji: string
  ): Promise<ChatMessage | null> {
    const { data: row, error } = await getClient()
      .from("chat_messages")
      .select("*")
      .eq("room_symbol", symbol.toUpperCase())
      .eq("id", messageId)
      .maybeSingle();
    if (error || !row) return null;

    const current = ((row as MessageRow).reactions ?? []).map((r) => ({ ...r }));
    let entry = current.find((r) => r.emoji === emoji);
    if (!entry) {
      entry = { emoji, count: 0, userIds: [] };
      current.push(entry);
    }
    const ids = new Set(entry.userIds ?? []);
    if (ids.has(actorKey)) ids.delete(actorKey);
    else ids.add(actorKey);
    entry.userIds = Array.from(ids);
    entry.count = entry.userIds.length;
    const cleaned = current.filter((r) => (r.userIds?.length ?? 0) > 0);

    const { data: updated, error: updErr } = await getClient()
      .from("chat_messages")
      .update({ reactions: cleaned })
      .eq("room_symbol", symbol.toUpperCase())
      .eq("id", messageId)
      .select("*")
      .single();
    if (updErr || !updated) return null;
    return projectRow(updated as MessageRow, actorKey);
  },

  async getSentiment(symbol: string, voterKey?: string): Promise<SentimentVoteSummary> {
    const key = symbol.toUpperCase();
    const { data } = await getClient()
      .from("sentiment_votes")
      .select("voter_key, stance")
      .eq("room_symbol", key);
    let bullCount = 0;
    let bearCount = 0;
    let watchCount = 0;
    let myVote: ChatStance = null;
    for (const r of (data ?? []) as { voter_key: string; stance: ChatStance }[]) {
      if (r.stance === "BULL") bullCount++;
      else if (r.stance === "BEAR") bearCount++;
      else if (r.stance === "WATCH") watchCount++;
      if (voterKey && r.voter_key === voterKey) myVote = r.stance;
    }
    return { symbol: key, bullCount, bearCount, watchCount, myVote };
  },

  async castSentimentVote(
    symbol: string,
    voterKey: string,
    stance: "BULL" | "BEAR" | "WATCH"
  ): Promise<SentimentVoteSummary> {
    const key = symbol.toUpperCase();
    await getClient().from("sentiment_votes").upsert(
      {
        room_symbol: key,
        voter_key: voterKey,
        stance,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "room_symbol,voter_key" }
    );
    return this.getSentiment(key, voterKey);
  },

  async findUserByEmail(email: string): Promise<StoredUserRecord | undefined> {
    const { data, error } = await getClient()
      .from("profiles")
      .select("*")
      .eq("email", email.toLowerCase())
      .maybeSingle();
    if (error || !data) return undefined;
    return mapProfile(data as ProfileRow);
  },

  async findUserById(id: string): Promise<StoredUserRecord | undefined> {
    const { data, error } = await getClient()
      .from("profiles")
      .select("*")
      .eq("id", id)
      .maybeSingle();
    if (error || !data) return undefined;
    return mapProfile(data as ProfileRow);
  },

  async createUser(params: {
    email: string;
    passwordHash: string;
    handle: string;
    country: string;
  }): Promise<UserProfile> {
    const id = generateId("usr");
    const { data, error } = await getClient()
      .from("profiles")
      .insert({
        id,
        email: params.email.toLowerCase(),
        password_hash: params.passwordHash,
        handle: params.handle,
        country: params.country,
        plan: "FREE",
        paper_balance: 25000,
        watchlist: ["BTC-USD", "RELIANCE.NS", "AAPL"],
      })
      .select("*")
      .single();
    if (error || !data) {
      throw new Error(`Supabase user create failed: ${error?.message ?? "unknown"}`);
    }
    const rec = mapProfile(data as ProfileRow);
    return {
      id: rec.id,
      email: rec.email,
      handle: rec.handle,
      country: rec.country,
      plan: rec.plan,
      paperBalance: rec.paperBalance,
      watchlist: rec.watchlist,
      createdAt: rec.createdAt,
    };
  },

  async toggleWatchlist(userId: string, symbol: string): Promise<UserProfile | null> {
    const user = await this.findUserById(userId);
    if (!user) return null;
    const norm = symbol.toUpperCase();
    const nextList = user.watchlist.includes(norm)
      ? user.watchlist.filter((s) => s !== norm)
      : [...user.watchlist, norm].slice(0, 30);

    const { data, error } = await getClient()
      .from("profiles")
      .update({ watchlist: nextList, updated_at: new Date().toISOString() })
      .eq("id", userId)
      .select("*")
      .single();
    if (error || !data) return null;
    const rec = mapProfile(data as ProfileRow);
    return {
      id: rec.id,
      email: rec.email,
      handle: rec.handle,
      country: rec.country,
      plan: rec.plan,
      paperBalance: rec.paperBalance,
      watchlist: rec.watchlist,
      createdAt: rec.createdAt,
    };
  },

  async createOrder(order: PaymentOrder): Promise<PaymentOrder> {
    const { data, error } = await getClient()
      .from("payment_orders")
      .insert({
        id: order.id,
        user_id: order.userId,
        provider: order.provider,
        plan: order.plan,
        amount: order.amount,
        currency: order.currency,
        status: order.status,
        provider_order_id: order.providerOrderId,
        test_mode: order.testMode,
      })
      .select("*")
      .single();
    if (error || !data) throw new Error(`Order insert failed: ${error?.message ?? "unknown"}`);
    return mapOrder(data as OrderRow);
  },

  async findOrderById(orderId: string): Promise<PaymentOrder | undefined> {
    const { data } = await getClient()
      .from("payment_orders")
      .select("*")
      .eq("id", orderId)
      .maybeSingle();
    return data ? mapOrder(data as OrderRow) : undefined;
  },

  async findOrderByProviderId(providerOrderId: string): Promise<PaymentOrder | undefined> {
    const { data } = await getClient()
      .from("payment_orders")
      .select("*")
      .eq("provider_order_id", providerOrderId)
      .maybeSingle();
    return data ? mapOrder(data as OrderRow) : undefined;
  },

  async markOrderPaid(orderId: string, providerPaymentId: string): Promise<PaymentOrder | null> {
    const { data, error } = await getClient()
      .from("payment_orders")
      .update({
        status: "PAID",
        provider_payment_id: providerPaymentId,
        updated_at: new Date().toISOString(),
      })
      .eq("id", orderId)
      .select("*")
      .maybeSingle();
    if (error || !data) return null;
    const order = mapOrder(data as OrderRow);
    await getClient()
      .from("profiles")
      .update({ plan: order.plan, updated_at: new Date().toISOString() })
      .eq("id", order.userId);
    return order;
  },

  async saveUserSecret(userId: string, label: string, plaintext: string) {
    const id = generateId("sec");
    const maskedHint = `••••••${plaintext.slice(-4)}`;
    const encryptedValue = encryptSecret(plaintext);
    const { data, error } = await getClient()
      .from("user_secrets")
      .upsert(
        { id, user_id: userId, label, encrypted_value: encryptedValue, masked_hint: maskedHint },
        { onConflict: "user_id,label" }
      )
      .select("id, label, masked_hint, created_at")
      .single();
    if (error || !data) throw new Error(`Secret save failed: ${error?.message ?? "unknown"}`);
    const row = data as { id: string; label: string; masked_hint: string; created_at: string };
    return {
      id: row.id,
      label: row.label,
      maskedHint: row.masked_hint,
      createdAt: Date.parse(row.created_at) || Date.now(),
    };
  },

  async listUserSecrets(userId: string) {
    const { data } = await getClient()
      .from("user_secrets")
      .select("id, label, masked_hint, created_at")
      .eq("user_id", userId)
      .order("created_at", { ascending: false });
    return ((data ?? []) as { id: string; label: string; masked_hint: string; created_at: string }[]).map((r) => ({
      id: r.id,
      label: r.label,
      maskedHint: r.masked_hint,
      createdAt: Date.parse(r.created_at) || Date.now(),
    }));
  },

  async readUserSecretPlaintext(userId: string, secretId: string): Promise<string | null> {
    const { data } = await getClient()
      .from("user_secrets")
      .select("encrypted_value")
      .eq("user_id", userId)
      .eq("id", secretId)
      .maybeSingle();
    if (!data) return null;
    return decryptSecret((data as { encrypted_value: string }).encrypted_value);
  },
};
