import type { ChatMessage, PaymentOrder, SentimentVoteSummary, UserProfile } from "../core/types";
import { dataStore } from "./store";
import { isSupabaseConfigured, supabaseStore } from "./supabase-store";

/**
 * Unified async repository layer.
 * - Uses Supabase PostgreSQL automatically when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set.
 * - Falls back seamlessly to local atomic JSON store with zero setup.
 */
export const dbRepo = {
  isUsingSupabase: () => isSupabaseConfigured(),

  async getMessages(symbol: string, limit = 120, viewerKey?: string): Promise<ChatMessage[]> {
    return isSupabaseConfigured()
      ? supabaseStore.getMessages(symbol, limit, viewerKey)
      : dataStore.getMessages(symbol, limit, viewerKey);
  },

  async findMessage(symbol: string, messageId: string): Promise<ChatMessage | undefined> {
    return isSupabaseConfigured()
      ? supabaseStore.findMessage(symbol, messageId)
      : dataStore.findMessage(symbol, messageId);
  },

  async addMessage(msg: ChatMessage, viewerKey?: string): Promise<ChatMessage> {
    return isSupabaseConfigured()
      ? supabaseStore.addMessage(msg, viewerKey)
      : dataStore.addMessage(msg, viewerKey);
  },

  async editMessage(symbol: string, messageId: string, actorKey: string, text: string) {
    return isSupabaseConfigured()
      ? supabaseStore.editMessage(symbol, messageId, actorKey, text)
      : dataStore.editMessage(symbol, messageId, actorKey, text);
  },

  async setPinned(symbol: string, messageId: string, pinned: boolean, viewerKey?: string) {
    return isSupabaseConfigured()
      ? supabaseStore.setPinned(symbol, messageId, pinned, viewerKey)
      : dataStore.setPinned(symbol, messageId, pinned, viewerKey);
  },

  async deleteMessage(symbol: string, messageId: string, actorKey: string) {
    return isSupabaseConfigured()
      ? supabaseStore.deleteMessage(symbol, messageId, actorKey)
      : dataStore.deleteMessage(symbol, messageId, actorKey);
  },

  async toggleReactionByActor(symbol: string, messageId: string, actorKey: string, emoji: string) {
    return isSupabaseConfigured()
      ? supabaseStore.toggleReactionByActor(symbol, messageId, actorKey, emoji)
      : dataStore.toggleReactionByActor(symbol, messageId, actorKey, emoji);
  },

  async getSentiment(symbol: string, voterKey?: string): Promise<SentimentVoteSummary> {
    return isSupabaseConfigured()
      ? supabaseStore.getSentiment(symbol, voterKey)
      : dataStore.getSentiment(symbol, voterKey);
  },

  async castSentimentVote(symbol: string, voterKey: string, stance: "BULL" | "BEAR" | "WATCH") {
    return isSupabaseConfigured()
      ? supabaseStore.castSentimentVote(symbol, voterKey, stance)
      : dataStore.castSentimentVote(symbol, voterKey, stance);
  },

  async findUserByEmail(email: string) {
    return isSupabaseConfigured()
      ? supabaseStore.findUserByEmail(email)
      : dataStore.findUserByEmail(email);
  },

  async findUserById(id: string) {
    return isSupabaseConfigured()
      ? supabaseStore.findUserById(id)
      : dataStore.findUserById(id);
  },

  async createUser(params: { email: string; passwordHash: string; handle: string; country: string }): Promise<UserProfile> {
    return isSupabaseConfigured()
      ? supabaseStore.createUser(params)
      : dataStore.createUser(params);
  },

  async toggleWatchlist(userId: string, symbol: string) {
    return isSupabaseConfigured()
      ? supabaseStore.toggleWatchlist(userId, symbol)
      : dataStore.toggleWatchlist(userId, symbol);
  },

  async createOrder(order: PaymentOrder) {
    return isSupabaseConfigured()
      ? supabaseStore.createOrder(order)
      : dataStore.createOrder(order);
  },

  async findOrderById(orderId: string) {
    return isSupabaseConfigured()
      ? supabaseStore.findOrderById(orderId)
      : dataStore.findOrderById(orderId);
  },

  async findOrderByProviderId(providerOrderId: string) {
    return isSupabaseConfigured()
      ? supabaseStore.findOrderByProviderId(providerOrderId)
      : dataStore.findOrderByProviderId(providerOrderId);
  },

  async markOrderPaid(orderId: string, providerPaymentId: string) {
    return isSupabaseConfigured()
      ? supabaseStore.markOrderPaid(orderId, providerPaymentId)
      : dataStore.markOrderPaid(orderId, providerPaymentId);
  },

  async saveUserSecret(userId: string, label: string, plaintext: string) {
    return isSupabaseConfigured()
      ? supabaseStore.saveUserSecret(userId, label, plaintext)
      : dataStore.saveUserSecret(userId, label, plaintext);
  },

  async listUserSecrets(userId: string) {
    return isSupabaseConfigured()
      ? supabaseStore.listUserSecrets(userId)
      : dataStore.listUserSecrets(userId);
  },

  sanitizeUser(u: {
    id: string;
    email: string;
    handle: string;
    country: string;
    plan: UserProfile["plan"];
    paperBalance: number;
    watchlist: string[];
    createdAt: number;
  }): UserProfile {
    return {
      id: u.id,
      email: u.email,
      handle: u.handle,
      country: u.country,
      plan: u.plan,
      paperBalance: u.paperBalance,
      watchlist: [...u.watchlist],
      createdAt: u.createdAt,
    };
  },
};
