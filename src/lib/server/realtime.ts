import type { ChatMessage } from "../core/types";

export type RoomRealtimeEvent =
  | { type: "message_new"; message: ChatMessage }
  | { type: "message_edit"; message: ChatMessage }
  | { type: "message_delete"; messageId: string }
  | { type: "message_pin"; message: ChatMessage }
  | { type: "message_react"; message: ChatMessage }
  | { type: "presence"; onlineCount: number; members: string[] }
  | { type: "typing"; typers: string[] };

type Listener = (event: RoomRealtimeEvent) => void;

interface PresenceEntry {
  clientId: string;
  handle: string;
  connectedAt: number;
}

interface TypingEntry {
  actorKey: string;
  handle: string;
  expiresAt: number;
}

/**
 * In-process real-time pub/sub + accurate connected presence + typing tracker.
 * Decoupled behind this tiny module so multi-instance scale can swap directly
 * to Supabase Realtime or Redis Pub/Sub without touching API routes or UI.
 */
class RoomRealtimeBus {
  private listeners = new Map<string, Set<Listener>>();
  private presence = new Map<string, Map<string, PresenceEntry>>();
  private typing = new Map<string, Map<string, TypingEntry>>();

  subscribe(
    symbol: string,
    clientId: string,
    handle: string,
    listener: Listener
  ): () => void {
    const key = symbol.toUpperCase();

    let set = this.listeners.get(key);
    if (!set) {
      set = new Set();
      this.listeners.set(key, set);
    }
    set.add(listener);

    let roomPres = this.presence.get(key);
    if (!roomPres) {
      roomPres = new Map();
      this.presence.set(key, roomPres);
    }
    roomPres.set(clientId, { clientId, handle, connectedAt: Date.now() });

    this.broadcastPresence(key);

    return () => {
      const s = this.listeners.get(key);
      if (s) {
        s.delete(listener);
        if (s.size === 0) this.listeners.delete(key);
      }
      const p = this.presence.get(key);
      if (p) {
        p.delete(clientId);
        if (p.size === 0) this.presence.delete(key);
      }
      this.broadcastPresence(key);
    };
  }

  getPresence(symbol: string): { onlineCount: number; members: string[] } {
    const key = symbol.toUpperCase();
    const roomPres = this.presence.get(key);
    if (!roomPres || roomPres.size === 0) {
      return { onlineCount: 0, members: [] };
    }
    const handles = Array.from(roomPres.values()).map((e) => e.handle);
    const unique = Array.from(new Set(handles)).slice(0, 12);
    return { onlineCount: roomPres.size, members: unique };
  }

  broadcastPresence(symbol: string): void {
    const key = symbol.toUpperCase();
    const info = this.getPresence(key);
    this.publish(key, {
      type: "presence",
      onlineCount: info.onlineCount,
      members: info.members,
    });
  }

  setTyping(symbol: string, actorKey: string, handle: string, isTyping: boolean): void {
    const key = symbol.toUpperCase();
    let roomTyp = this.typing.get(key);
    if (!roomTyp) {
      roomTyp = new Map();
      this.typing.set(key, roomTyp);
    }
    if (isTyping) {
      roomTyp.set(actorKey, { actorKey, handle, expiresAt: Date.now() + 4000 });
    } else {
      roomTyp.delete(actorKey);
    }
    this.pruneAndBroadcastTyping(key);
  }

  private pruneAndBroadcastTyping(key: string): void {
    const roomTyp = this.typing.get(key);
    const now = Date.now();
    const active: string[] = [];
    if (roomTyp) {
      for (const [k, entry] of roomTyp.entries()) {
        if (entry.expiresAt <= now) {
          roomTyp.delete(k);
        } else {
          active.push(entry.handle);
        }
      }
      if (roomTyp.size === 0) this.typing.delete(key);
    }
    this.publish(key, { type: "typing", typers: Array.from(new Set(active)) });
  }

  publish(symbol: string, event: RoomRealtimeEvent): void {
    const key = symbol.toUpperCase();
    const set = this.listeners.get(key);
    if (!set || set.size === 0) return;
    for (const fn of set) {
      try {
        fn(event);
      } catch {
        // Ignore broken listener streams; cleanup handles unsubscribe
      }
    }
  }
}

const g = globalThis as unknown as { __tpRealtimeBus?: RoomRealtimeBus };
export const realtimeBus = g.__tpRealtimeBus ?? new RoomRealtimeBus();
if (process.env.NODE_ENV !== "production") {
  g.__tpRealtimeBus = realtimeBus;
}
