"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  Bot,
  Check,
  Copy,
  CornerUpLeft,
  DollarSign,
  Hash,
  MessageSquare,
  Pencil,
  Pin,
  Search,
  SendHorizontal,
  Smile,
  Trash2,
  UserPen,
  X,
} from "lucide-react";
import { createClient, type RealtimeChannel, type SupabaseClient } from "@supabase/supabase-js";
import type {
  ChatMessage,
  ChatStance,
  InstrumentSpec,
  PublicRealtimeConfig,
} from "@/lib/core/types";
import { formatMoney } from "@/lib/market/instruments";
import { apiFetch } from "@/lib/platform/api-client";
import { getApiBaseUrl, platformStorage } from "@/lib/platform/adapter";

interface GroupChatRailProps {
  spec: InstrumentSpec;
  currentPrice: number;
  initialMessages: ChatMessage[];
  messagesSyncedAt?: number;
  realtimeConfig?: PublicRealtimeConfig;
  initialOnlineCount: number;
  initialActorId?: string;
  userHandle?: string;
}

interface PgMessageRow {
  id: string;
  room_symbol: string;
  author_type: ChatMessage["authorType"];
  author_id: string;
  author_name: string;
  author_badge?: string | null;
  author_country?: string | null;
  stance: ChatStance;
  body: string;
  reply_to?: ChatMessage["replyTo"] | null;
  price_snapshot?: number | string | null;
  pinned?: boolean;
  edited_at?: string | null;
  ai_meta?: ChatMessage["aiMeta"] | null;
  reactions?: Array<{ emoji: string; count?: number; userIds?: string[] }> | null;
  created_at: string;
}

let cachedBrowserSb: { key: string; client: SupabaseClient } | null = null;
function getBrowserSupabase(url: string, anonKey: string): SupabaseClient {
  const key = `${url}::${anonKey.slice(0, 16)}`;
  if (cachedBrowserSb && cachedBrowserSb.key === key) {
    return cachedBrowserSb.client;
  }
  const client = createClient(url, anonKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    realtime: { params: { eventsPerSecond: 10 } },
  });
  cachedBrowserSb = { key, client };
  return client;
}

function mapPgRowToMessage(
  row: PgMessageRow,
  prevReactions?: ChatMessage["reactions"]
): ChatMessage {
  const prevMine = new Set((prevReactions ?? []).filter((r) => r.reactedByMe).map((r) => r.emoji));
  const reactions = (row.reactions ?? [])
    .map((r) => ({
      emoji: r.emoji,
      count: Array.isArray(r.userIds) && r.userIds.length > 0 ? r.userIds.length : Number(r.count ?? 0),
      reactedByMe: prevMine.has(r.emoji),
    }))
    .filter((r) => r.count > 0);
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

function createTabClientKey(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `tab_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

const QUICK_REACTIONS = ["🚀", "🔥", "👍", "👀", "⚠️", "💯"] as const;
const COMPOSER_EMOJIS = ["🚀", "🔥", "👍", "📈", "📉", "👀", "💯", "🎯", "⚠️", "💰", "🙌", "🤝"];

function formatTime(ts: number): string {
  return new Date(ts).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

function avatarTone(name: string): string {
  const tones = [
    "bg-indigo-100 text-indigo-700",
    "bg-emerald-100 text-emerald-700",
    "bg-sky-100 text-sky-700",
    "bg-amber-100 text-amber-800",
    "bg-rose-100 text-rose-700",
    "bg-violet-100 text-violet-700",
    "bg-teal-100 text-teal-700",
  ];
  let sum = 0;
  for (let i = 0; i < name.length; i++) sum += name.charCodeAt(i);
  return tones[sum % tones.length] ?? "bg-slate-100 text-slate-700";
}

export function GroupChatRail({
  spec,
  currentPrice,
  initialMessages,
  messagesSyncedAt = 0,
  realtimeConfig,
  initialOnlineCount,
  initialActorId,
  userHandle,
}: GroupChatRailProps) {
  const [messages, setMessages] = useState<ChatMessage[]>(initialMessages);
  const [onlineCount, setOnlineCount] = useState<number>(initialOnlineCount);
  const [onlineMembers, setOnlineMembers] = useState<string[]>([]);
  const [actorId, setActorId] = useState<string>(initialActorId ?? "");
  const [streamConnected, setStreamConnected] = useState(false);

  const [guestHandle, setGuestHandle] = useState("Guest");
  const [handleEditorOpen, setHandleEditorOpen] = useState(false);
  const [handleDraft, setHandleDraft] = useState("");

  const [filterTab, setFilterTab] = useState<"ALL" | "PINNED" | "CALLS">("ALL");
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");

  const [draft, setDraft] = useState("");
  const [stance, setStance] = useState<ChatStance>(null);
  const [replyTo, setReplyTo] = useState<ChatMessage | null>(null);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [reactPickerFor, setReactPickerFor] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);

  const [typers, setTypers] = useState<string[]>([]);
  const [unreadCount, setUnreadCount] = useState(0);
  const [atBottom, setAtBottom] = useState(true);

  const scrollRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const lastTypingSentRef = useRef<number>(0);
  const typingStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const atBottomRef = useRef(true);
  const clientKeyRef = useRef<string>("");
  const activeChannelRef = useRef<RealtimeChannel | null>(null);
  const remoteTypersRef = useRef<Map<string, { handle: string; expiresAt: number }>>(new Map());
  const sentAtByIdRef = useRef<Map<string, number>>(new Map());
  const deletedIdsRef = useRef<Set<string>>(new Set());
  const streamConnectedRef = useRef(false);
  const effectiveHandleRef = useRef(userHandle ?? guestHandle);
  const actorIdRef = useRef(initialActorId ?? "");

  const effectiveHandle = userHandle ?? guestHandle;
  const rtProvider = realtimeConfig?.provider ?? "SSE";
  const rtUrl = realtimeConfig?.provider === "SUPABASE_REALTIME" ? realtimeConfig.supabaseUrl : "";
  const rtAnon = realtimeConfig?.provider === "SUPABASE_REALTIME" ? realtimeConfig.supabaseAnonKey : "";
  const useSupabaseRealtime = rtProvider === "SUPABASE_REALTIME" && Boolean(rtUrl && rtAnon);

  useEffect(() => {
    effectiveHandleRef.current = effectiveHandle;
  }, [effectiveHandle]);

  useEffect(() => {
    actorIdRef.current = actorId;
  }, [actorId]);

  useEffect(() => {
    streamConnectedRef.current = streamConnected;
  }, [streamConnected]);

  // Load saved guest display handle once
  useEffect(() => {
    const saved = platformStorage.get("chat_handle");
    if (saved && saved.trim().length >= 2) {
      setGuestHandle(saved.trim());
    }
  }, []);

  const scrollToBottom = useCallback((smooth = true) => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: smooth ? "smooth" : "auto" });
    setUnreadCount(0);
    setAtBottom(true);
    atBottomRef.current = true;
  }, []);

  const reconcileServerMessages = useCallback(
    (serverMsgs: ChatMessage[], snapshotTs: number) => {
      let addedCount = 0;
      setMessages((prev) => {
        const prevMap = new Map(prev.map((m) => [m.id, m]));
        const serverIds = new Set<string>();
        const nextList: ChatMessage[] = [];

        for (const srv of serverMsgs) {
          if (deletedIdsRef.current.has(srv.id)) continue;
          serverIds.add(srv.id);
          const existing = prevMap.get(srv.id);
          if (!existing) {
            addedCount++;
            nextList.push(srv);
          } else {
            // Prefer authoritative server snapshot for edits, pins, and per-user reactions
            nextList.push({
              ...existing,
              ...srv,
              reactions: srv.reactions,
            });
          }
        }

        // Preserve any brand-new local message whose write finished after snapshotTs started
        for (const local of prev) {
          if (serverIds.has(local.id) || deletedIdsRef.current.has(local.id)) continue;
          const sentAt = sentAtByIdRef.current.get(local.id);
          if (sentAt !== undefined && sentAt >= snapshotTs - 1500) {
            nextList.push(local);
          } else if (local.createdAt >= snapshotTs - 4000) {
            nextList.push(local);
          }
        }

        nextList.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
        return nextList;
      });

      if (addedCount > 0) {
        if (atBottomRef.current) {
          requestAnimationFrame(() => scrollToBottom(true));
        } else {
          setUnreadCount((c) => c + addedCount);
        }
      }
    },
    [scrollToBottom]
  );

  const syncMessagesFromServer = useCallback(async () => {
    const startedAt = Date.now();
    const res = await apiFetch<{
      messages: ChatMessage[];
      myActorId?: string;
      syncedAt?: number;
    }>(`/api/v1/rooms/${encodeURIComponent(spec.symbol)}/messages`);
    if (!res.ok) return;
    if (res.data.myActorId) setActorId(res.data.myActorId);
    reconcileServerMessages(res.data.messages, res.data.syncedAt ?? startedAt);
  }, [spec.symbol, reconcileServerMessages]);

  // Reconcile incoming background room refreshes (without clobbering draft/reply/edit!)
  useEffect(() => {
    if (!messagesSyncedAt) return;
    reconcileServerMessages(initialMessages, messagesSyncedAt);
  }, [initialMessages, messagesSyncedAt, reconcileServerMessages]);

  // Keep global remote typing list pruned when someone closes their tab mid-typing
  useEffect(() => {
    if (typers.length === 0 || !useSupabaseRealtime) return;
    const timer = setInterval(() => {
      const now = Date.now();
      const active: string[] = [];
      for (const [k, entry] of remoteTypersRef.current.entries()) {
        if (entry.expiresAt <= now) remoteTypersRef.current.delete(k);
        else active.push(entry.handle);
      }
      setTypers(Array.from(new Set(active)));
    }, 1000);
    return () => clearInterval(timer);
  }, [typers.length, useSupabaseRealtime]);

  // Global cross-isolate real-time transport:
  // 1) Primary (production on Cloudflare Workers): Supabase Realtime
  //    - postgres_changes (RLS-verified, unspoofable INSERT/UPDATE/DELETE)
  //    - Presence (accurate worldwide online count across all isolates)
  //    - Broadcast (ephemeral typing indicators with zero Worker quota burn)
  // 2) Fallback (local dev without Supabase): in-process SSE EventSource
  useEffect(() => {
    if (!clientKeyRef.current) clientKeyRef.current = createTabClientKey();
    const clientKey = clientKeyRef.current;
    const roomSym = spec.symbol.toUpperCase();

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        syncMessagesFromServer();
      }
    };
    const onFocus = () => {
      syncMessagesFromServer();
    };
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onVisibility);

    // Safety poll ONLY when live WebSocket/SSE stream is disconnected
    const fallbackPoll = setInterval(() => {
      if (!streamConnectedRef.current && document.visibilityState === "visible") {
        syncMessagesFromServer();
      }
    }, 3_000);

    if (rtProvider === "SUPABASE_REALTIME" && rtUrl && rtAnon) {
      const supabase = getBrowserSupabase(rtUrl, rtAnon);
      const channel = supabase.channel(`tradchat:${roomSym}`, {
        config: {
          presence: { key: clientKey },
          broadcast: { self: false },
        },
      });
      activeChannelRef.current = channel;

      const syncPresenceState = () => {
        const state = channel.presenceState<{ handle?: string }>();
        let count = 0;
        const handles: string[] = [];
        for (const metas of Object.values(state)) {
          count += Math.max(1, metas.length);
          for (const m of metas) {
            if (m.handle) handles.push(m.handle);
          }
        }
        setOnlineCount(Math.max(1, count));
        setOnlineMembers(Array.from(new Set(handles)).slice(0, 12));
      };

      const syncTypers = () => {
        const now = Date.now();
        const active: string[] = [];
        for (const [k, entry] of remoteTypersRef.current.entries()) {
          if (entry.expiresAt <= now) remoteTypersRef.current.delete(k);
          else active.push(entry.handle);
        }
        setTypers(Array.from(new Set(active)));
      };

      channel
        .on(
          "postgres_changes",
          {
            event: "INSERT",
            schema: "public",
            table: "chat_messages",
            filter: `room_symbol=eq.${roomSym}`,
          },
          (payload) => {
            const row = payload.new as PgMessageRow | undefined;
            if (!row?.id || deletedIdsRef.current.has(row.id)) return;
            const incoming = mapPgRowToMessage(row);
            let isNew = false;
            setMessages((prev) => {
              if (prev.some((m) => m.id === incoming.id)) return prev;
              isNew = true;
              const next = [...prev, incoming];
              next.sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
              return next;
            });
            if (isNew) {
              if (atBottomRef.current) {
                requestAnimationFrame(() => scrollToBottom(true));
              } else {
                setUnreadCount((c) => c + 1);
              }
            }
          }
        )
        .on(
          "postgres_changes",
          {
            event: "UPDATE",
            schema: "public",
            table: "chat_messages",
            filter: `room_symbol=eq.${roomSym}`,
          },
          (payload) => {
            const row = payload.new as PgMessageRow | undefined;
            if (!row?.id) return;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== row.id) return m;
                return mapPgRowToMessage(row, m.reactions);
              })
            );
          }
        )
        .on(
          "postgres_changes",
          { event: "DELETE", schema: "public", table: "chat_messages" },
          (payload) => {
            const deletedId = (payload.old as { id?: string } | undefined)?.id;
            if (!deletedId) return;
            deletedIdsRef.current.add(deletedId);
            setMessages((prev) => {
              if (!prev.some((m) => m.id === deletedId)) return prev;
              return prev.filter((m) => m.id !== deletedId);
            });
          }
        )
        .on("presence", { event: "sync" }, syncPresenceState)
        .on("broadcast", { event: "typing" }, (evt) => {
          const data = (evt.payload ?? {}) as {
            clientKey?: string;
            handle?: string;
            isTyping?: boolean;
          };
          if (!data.clientKey || data.clientKey === clientKey || !data.handle) return;
          if (data.isTyping) {
            remoteTypersRef.current.set(data.clientKey, {
              handle: data.handle,
              expiresAt: Date.now() + 4000,
            });
          } else {
            remoteTypersRef.current.delete(data.clientKey);
          }
          syncTypers();
        })
        .subscribe((status) => {
          if (status === "SUBSCRIBED") {
            setStreamConnected(true);
            channel
              .track({
                handle: effectiveHandleRef.current,
                actorId: actorIdRef.current || undefined,
                onlineAt: Date.now(),
              })
              .catch(() => {});
            // Reconcile once right after subscribe to close the brief initial WAL attach window
            syncMessagesFromServer();
          } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
            setStreamConnected(false);
          }
        });

      const remoteTypers = remoteTypersRef.current;
      return () => {
        clearInterval(fallbackPoll);
        window.removeEventListener("focus", onFocus);
        document.removeEventListener("visibilitychange", onVisibility);
        activeChannelRef.current = null;
        remoteTypers.clear();
        setStreamConnected(false);
        supabase.removeChannel(channel).catch(() => {});
      };
    }

    // Fallback SSE mode (used in local dev without Supabase credentials)
    const base = getApiBaseUrl();
    const url = `${base}/api/v1/rooms/${encodeURIComponent(roomSym)}/stream?handle=${encodeURIComponent(effectiveHandleRef.current)}`;
    const es = new EventSource(url, { withCredentials: true });

    es.onopen = () => setStreamConnected(true);
    es.onerror = () => setStreamConnected(false);

    es.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data) as {
          type: string;
          actorId?: string;
          message?: ChatMessage;
          messageId?: string;
          onlineCount?: number;
          members?: string[];
          typers?: string[];
        };

        if (data.type === "connected" && data.actorId) {
          setActorId(data.actorId);
          setStreamConnected(true);
          syncMessagesFromServer();
        } else if (data.type === "presence") {
          if (typeof data.onlineCount === "number") setOnlineCount(data.onlineCount);
          if (Array.isArray(data.members)) setOnlineMembers(data.members);
        } else if (data.type === "typing" && Array.isArray(data.typers)) {
          setTypers(data.typers.filter((h) => h !== effectiveHandleRef.current));
        } else if (data.type === "message_new" && data.message) {
          const incoming = data.message;
          setMessages((prev) => {
            if (prev.some((m) => m.id === incoming.id)) return prev;
            return [...prev, incoming];
          });
          if (atBottomRef.current) {
            requestAnimationFrame(() => scrollToBottom(true));
          } else {
            setUnreadCount((c) => c + 1);
          }
        } else if (data.type === "message_edit" && data.message) {
          const updated = data.message;
          setMessages((prev) =>
            prev.map((m) =>
              m.id === updated.id ? { ...m, text: updated.text, editedAt: updated.editedAt } : m
            )
          );
        } else if (data.type === "message_pin" && data.message) {
          const updated = data.message;
          setMessages((prev) =>
            prev.map((m) => (m.id === updated.id ? { ...m, pinned: updated.pinned } : m))
          );
        } else if (data.type === "message_delete" && data.messageId) {
          const deletedId = data.messageId;
          deletedIdsRef.current.add(deletedId);
          setMessages((prev) => prev.filter((m) => m.id !== deletedId));
        } else if (data.type === "message_react" && data.message) {
          const updated = data.message;
          setMessages((prev) =>
            prev.map((m) => {
              if (m.id !== updated.id) return m;
              const prevMine = new Set(m.reactions.filter((r) => r.reactedByMe).map((r) => r.emoji));
              return {
                ...m,
                reactions: updated.reactions.map((r) => ({
                  ...r,
                  reactedByMe: prevMine.has(r.emoji),
                })),
              };
            })
          );
        }
      } catch {
        // Ignore malformed event chunk
      }
    };

    return () => {
      clearInterval(fallbackPoll);
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onVisibility);
      es.close();
      setStreamConnected(false);
    };
  }, [spec.symbol, rtProvider, rtUrl, rtAnon, scrollToBottom, syncMessagesFromServer]);

  // Update tracked Presence display name without tearing down the WebSocket
  useEffect(() => {
    const ch = activeChannelRef.current;
    if (!ch || !streamConnected || !useSupabaseRealtime) return;
    ch.track({
      handle: effectiveHandle,
      actorId: actorId || undefined,
      onlineAt: Date.now(),
    }).catch(() => {});
  }, [effectiveHandle, actorId, streamConnected, useSupabaseRealtime]);

  // Initial scroll to latest message on room open
  useEffect(() => {
    requestAnimationFrame(() => scrollToBottom(false));
  }, [spec.symbol, scrollToBottom]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const isNearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 64;
    setAtBottom(isNearBottom);
    atBottomRef.current = isNearBottom;
    if (isNearBottom) setUnreadCount(0);
  };

  const emitTyping = useCallback(
    (isTyping: boolean) => {
      if (useSupabaseRealtime) {
        const ch = activeChannelRef.current;
        if (ch && streamConnectedRef.current) {
          ch.send({
            type: "broadcast",
            event: "typing",
            payload: {
              clientKey: clientKeyRef.current,
              handle: effectiveHandle,
              isTyping,
            },
          }).catch(() => {});
        }
        return;
      }
      apiFetch(`/api/v1/rooms/${encodeURIComponent(spec.symbol)}/typing`, {
        method: "POST",
        body: JSON.stringify({ isTyping, handle: effectiveHandle }),
      }).catch(() => {});
    },
    [spec.symbol, effectiveHandle, useSupabaseRealtime]
  );

  const handleDraftChange = (val: string) => {
    setDraft(val);
    setChatError(null);
    const now = Date.now();
    if (val.trim() && now - lastTypingSentRef.current > 2200) {
      lastTypingSentRef.current = now;
      emitTyping(true);
    }
    if (typingStopTimerRef.current) clearTimeout(typingStopTimerRef.current);
    typingStopTimerRef.current = setTimeout(() => emitTyping(false), 2800);
  };

  const sendMessage = async () => {
    const text = draft.trim();
    if (!text || sending) return;
    setSending(true);
    setChatError(null);
    setEmojiOpen(false);
    const replyParent = replyTo;

    const res = await apiFetch<{
      message: ChatMessage;
      aiMessage: ChatMessage | null;
      myActorId?: string;
    }>(`/api/v1/rooms/${encodeURIComponent(spec.symbol)}/messages`, {
      method: "POST",
      body: JSON.stringify({
        text,
        stance,
        replyToId: replyParent?.id,
        priceSnapshot: currentPrice,
        authorName: userHandle ? undefined : guestHandle,
      }),
    });

    setSending(false);
    if (!res.ok) {
      setChatError(res.error.message);
      return;
    }

    if (res.data.myActorId) setActorId(res.data.myActorId);
    const confirmedAt = Date.now();
    sentAtByIdRef.current.set(res.data.message.id, confirmedAt);
    if (res.data.aiMessage) sentAtByIdRef.current.set(res.data.aiMessage.id, confirmedAt);
    setDraft("");
    setReplyTo(null);
    setMessages((prev) => {
      const next = [...prev];
      if (!next.some((m) => m.id === res.data.message.id)) next.push(res.data.message);
      if (res.data.aiMessage && !next.some((m) => m.id === res.data.aiMessage!.id)) {
        next.push(res.data.aiMessage);
      }
      return next;
    });
    emitTyping(false);
    requestAnimationFrame(() => scrollToBottom(true));
  };

  const saveEdit = async (messageId: string) => {
    const text = editDraft.trim();
    if (!text) return;
    const res = await apiFetch<{ message: ChatMessage }>(
      `/api/v1/rooms/${encodeURIComponent(spec.symbol)}/messages/${encodeURIComponent(messageId)}`,
      { method: "PATCH", body: JSON.stringify({ text }) }
    );
    if (!res.ok) {
      setChatError(res.error.message);
      return;
    }
    setMessages((prev) => prev.map((m) => (m.id === messageId ? res.data.message : m)));
    setEditingId(null);
    setEditDraft("");
  };

  const togglePin = async (msg: ChatMessage) => {
    const res = await apiFetch<{ message: ChatMessage }>(
      `/api/v1/rooms/${encodeURIComponent(spec.symbol)}/messages/${encodeURIComponent(msg.id)}`,
      { method: "PATCH", body: JSON.stringify({ pinned: !msg.pinned }) }
    );
    if (res.ok) {
      setMessages((prev) => prev.map((m) => (m.id === msg.id ? res.data.message : m)));
    }
  };

  const deleteMessage = async (messageId: string) => {
    const res = await apiFetch(
      `/api/v1/rooms/${encodeURIComponent(spec.symbol)}/messages/${encodeURIComponent(messageId)}`,
      { method: "DELETE" }
    );
    if (!res.ok) {
      setChatError(res.error.message);
      return;
    }
    deletedIdsRef.current.add(messageId);
    if (deletedIdsRef.current.size > 120) {
      const first = deletedIdsRef.current.values().next().value;
      if (first) deletedIdsRef.current.delete(first);
    }
    setMessages((prev) => prev.filter((m) => m.id !== messageId));
  };

  const toggleReaction = async (messageId: string, emoji: (typeof QUICK_REACTIONS)[number]) => {
    setReactPickerFor(null);
    const res = await apiFetch<{ message: ChatMessage }>(
      `/api/v1/rooms/${encodeURIComponent(spec.symbol)}/reactions`,
      { method: "POST", body: JSON.stringify({ messageId, emoji }) }
    );
    if (res.ok) {
      setMessages((prev) => prev.map((m) => (m.id === messageId ? res.data.message : m)));
    }
  };

  const copyText = (msg: ChatMessage) => {
    navigator.clipboard?.writeText(msg.text).catch(() => {});
    setCopiedId(msg.id);
    setTimeout(() => setCopiedId(null), 1400);
  };

  const jumpToMessage = (id: string) => {
    const el = document.getElementById(`chat-msg-${id}`);
    if (!el) return;
    el.scrollIntoView({ behavior: "smooth", block: "center" });
    setHighlightedId(id);
    setTimeout(() => setHighlightedId(null), 1600);
  };

  const saveGuestHandle = () => {
    const clean = handleDraft.trim().replace(/[^A-Za-z0-9_.\- ]/g, "").slice(0, 22);
    if (clean.length < 2) return;
    setGuestHandle(clean);
    platformStorage.set("chat_handle", clean);
    setHandleEditorOpen(false);
  };

  const pinnedMessages = useMemo(() => messages.filter((m) => m.pinned), [messages]);
  const latestPinned = pinnedMessages[pinnedMessages.length - 1];

  const visibleMessages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return messages.filter((m) => {
      if (filterTab === "PINNED" && !m.pinned) return false;
      if (filterTab === "CALLS" && !m.stance && m.authorType !== "AI") return false;
      if (q) {
        return (
          m.text.toLowerCase().includes(q) ||
          m.authorName.toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [messages, filterTab, searchQuery]);

  return (
    <aside className="flex h-[560px] flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.04)] lg:h-full lg:min-h-0">
      {/* Modern Original Header (Slack / Linear / TradePulse Pro aesthetic) */}
      <div className="shrink-0 border-b border-slate-200 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-2.5">
            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-slate-900 text-white">
              <Hash className="h-4 w-4 stroke-[2.4]" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h2 className="truncate text-sm font-bold tracking-tight text-slate-900">
                  {spec.displaySymbol.toLowerCase()}
                </h2>
                <span className="rounded-md bg-slate-100 px-1.5 py-0.5 text-[10px] font-semibold text-slate-600">
                  {spec.exchange}
                </span>
              </div>
              <div
                className="flex items-center gap-1.5 text-[11px] text-slate-500"
                title={onlineMembers.length > 0 ? `Connected: ${onlineMembers.join(", ")}` : undefined}
              >
                <span
                  className={`h-1.5 w-1.5 rounded-full ${
                    streamConnected ? "bg-emerald-500 live-pulse" : "bg-amber-400"
                  }`}
                />
                <span>
                  {streamConnected
                    ? `${Math.max(1, onlineCount)} online live`
                    : "Syncing live…"}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-1">
            {!userHandle && (
              <button
                type="button"
                onClick={() => {
                  setHandleDraft(guestHandle);
                  setHandleEditorOpen((v) => !v);
                }}
                title="Set your display name"
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-semibold text-slate-700 transition hover:bg-slate-100"
              >
                <UserPen className="h-3 w-3" />
                <span className="max-w-[78px] truncate">{guestHandle}</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                setSearchOpen((v) => !v);
                if (searchOpen) setSearchQuery("");
              }}
              aria-label="Search chat"
              className={`rounded-lg p-1.5 transition ${
                searchOpen ? "bg-slate-900 text-white" : "text-slate-500 hover:bg-slate-100"
              }`}
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Inline Display Name Picker */}
        {handleEditorOpen && !userHandle && (
          <div className="mt-2.5 flex items-center gap-2 rounded-xl border border-slate-200 bg-slate-50 p-2">
            <input
              type="text"
              value={handleDraft}
              maxLength={22}
              onChange={(e) => setHandleDraft(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && saveGuestHandle()}
              placeholder="Choose display name"
              className="min-w-0 flex-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs outline-none focus:border-slate-900"
            />
            <button
              type="button"
              onClick={saveGuestHandle}
              className="rounded-lg bg-slate-900 px-3 py-1 text-xs font-semibold text-white"
            >
              Save
            </button>
          </div>
        )}

        {/* Inline Search Input */}
        {searchOpen && (
          <div className="relative mt-2.5">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              autoFocus
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Filter messages or usernames…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50 py-1.5 pr-7 pl-8 text-xs outline-none focus:border-blue-500 focus:bg-white"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute top-1/2 right-2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        )}

        {/* Filter Tabs */}
        <div className="mt-2.5 flex items-center gap-1">
          {[
            { id: "ALL", label: `All (${messages.length})` },
            { id: "CALLS", label: "Calls" },
            { id: "PINNED", label: `Pinned (${pinnedMessages.length})` },
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setFilterTab(t.id as "ALL" | "PINNED" | "CALLS")}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-semibold transition ${
                filterTab === t.id
                  ? "bg-slate-900 text-white"
                  : "text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
      </div>

      {/* Collapsible Latest Pinned Banner */}
      {latestPinned && filterTab === "ALL" && (
        <button
          type="button"
          onClick={() => jumpToMessage(latestPinned.id)}
          className="flex shrink-0 items-center gap-2 border-b border-amber-100 bg-amber-50/70 px-4 py-2 text-left text-xs transition hover:bg-amber-50"
        >
          <Pin className="h-3.5 w-3.5 shrink-0 text-amber-600" />
          <span className="truncate font-medium text-amber-950">
            <strong className="font-semibold">{latestPinned.authorName}:</strong>{" "}
            {latestPinned.text}
          </span>
        </button>
      )}

      {/* Real-Time Message Stream */}
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollRef}
          onScroll={handleScroll}
          className="flex-1 space-y-1 overflow-y-auto px-3 py-3"
        >
          {visibleMessages.length === 0 ? (
            <div className="flex h-full flex-col items-center justify-center px-6 text-center">
              <div className="mb-3 flex h-11 w-11 items-center justify-center rounded-2xl bg-slate-100 text-slate-400">
                <MessageSquare className="h-5 w-5" />
              </div>
              <p className="text-sm font-semibold text-slate-800">
                {filterTab === "PINNED"
                  ? "No pinned messages yet"
                  : filterTab === "CALLS"
                    ? "No Bullish or Bearish calls yet"
                    : searchQuery
                      ? "No messages match your search"
                      : `No messages in #${spec.displaySymbol.toLowerCase()} yet`}
              </p>
              <p className="mt-1 max-w-[260px] text-xs leading-relaxed text-slate-500">
                {filterTab === "ALL" && !searchQuery
                  ? "Everything here is real — messages sync instantaneously in real time across tabs and users. Start the conversation below or type @ai."
                  : "Try switching back to All messages."}
              </p>
            </div>
          ) : (
            visibleMessages.map((msg) => {
              const isOwn = Boolean(actorId && msg.authorId === actorId && msg.authorType === "USER");
              const isAi = msg.authorType === "AI";
              const isEditing = editingId === msg.id;
              const isHighlighted = highlightedId === msg.id;

              // Real price performance since message was posted!
              let deltaSincePct: number | null = null;
              if (msg.priceSnapshot && msg.priceSnapshot > 0 && currentPrice > 0) {
                deltaSincePct = ((currentPrice - msg.priceSnapshot) / msg.priceSnapshot) * 100;
              }

              return (
                <div
                  key={msg.id}
                  id={`chat-msg-${msg.id}`}
                  className={`group relative rounded-xl px-2.5 py-2 transition ${
                    isHighlighted
                      ? "bg-blue-50 ring-1 ring-blue-200"
                      : isAi
                        ? "border border-indigo-100 bg-indigo-50/50"
                        : "hover:bg-slate-50"
                  }`}
                >
                  {/* Floating Hover Action Toolbar (Slack / Linear style) */}
                  {!isEditing && (
                    <div className="pointer-events-none absolute -top-3 right-2 z-10 flex items-center gap-0.5 rounded-lg border border-slate-200 bg-white p-0.5 opacity-0 shadow-sm transition group-hover:pointer-events-auto group-hover:opacity-100">
                      <button
                        type="button"
                        onClick={() => setReactPickerFor((p) => (p === msg.id ? null : msg.id))}
                        title="Add reaction"
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        <Smile className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setReplyTo(msg);
                          textareaRef.current?.focus();
                        }}
                        title="Reply"
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        <CornerUpLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => togglePin(msg)}
                        title={msg.pinned ? "Unpin" : "Pin"}
                        className={`rounded p-1 hover:bg-slate-100 ${
                          msg.pinned ? "text-amber-600" : "text-slate-500 hover:text-slate-900"
                        }`}
                      >
                        <Pin className="h-3.5 w-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText(msg)}
                        title="Copy"
                        className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                      >
                        {copiedId === msg.id ? (
                          <Check className="h-3.5 w-3.5 text-emerald-600" />
                        ) : (
                          <Copy className="h-3.5 w-3.5" />
                        )}
                      </button>
                      {isOwn && (
                        <>
                          <button
                            type="button"
                            onClick={() => {
                              setEditingId(msg.id);
                              setEditDraft(msg.text);
                            }}
                            title="Edit"
                            className="rounded p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-900"
                          >
                            <Pencil className="h-3.5 w-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={() => deleteMessage(msg.id)}
                            title="Delete"
                            className="rounded p-1 text-slate-500 hover:bg-rose-50 hover:text-rose-600"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  )}

                  {/* Quick Reaction Picker Popover */}
                  {reactPickerFor === msg.id && (
                    <div className="absolute top-6 right-2 z-20 flex items-center gap-0.5 rounded-full border border-slate-200 bg-white px-1.5 py-1 shadow-lg">
                      {QUICK_REACTIONS.map((emoji) => (
                        <button
                          key={emoji}
                          type="button"
                          onClick={() => toggleReaction(msg.id, emoji)}
                          className="rounded-full px-1.5 py-0.5 text-sm transition hover:scale-125 hover:bg-slate-100"
                        >
                          {emoji}
                        </button>
                      ))}
                    </div>
                  )}

                  <div className="flex items-start gap-2.5">
                    <div
                      className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl text-[11px] font-bold uppercase ${
                        isAi ? "bg-indigo-600 text-white" : avatarTone(msg.authorName)
                      }`}
                    >
                      {isAi ? <Bot className="h-4 w-4" /> : msg.authorName.slice(0, 2)}
                    </div>

                    <div className="min-w-0 flex-1">
                      {/* Author Header Line */}
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[12.5px] font-bold text-slate-900">
                          {msg.authorName}
                        </span>
                        {isOwn && (
                          <span className="rounded bg-slate-200/70 px-1 py-0.2 text-[9.5px] font-semibold text-slate-600">
                            you
                          </span>
                        )}
                        {isAi && (
                          <span className="rounded bg-indigo-100 px-1.5 py-0.2 text-[9.5px] font-bold text-indigo-700">
                            AI
                          </span>
                        )}
                        {msg.stance === "BULL" && (
                          <span className="rounded-md bg-emerald-100 px-1.5 py-0.2 text-[9.5px] font-bold text-emerald-700">
                            Bullish
                          </span>
                        )}
                        {msg.stance === "BEAR" && (
                          <span className="rounded-md bg-rose-100 px-1.5 py-0.2 text-[9.5px] font-bold text-rose-700">
                            Bearish
                          </span>
                        )}
                        {msg.pinned && (
                          <Pin className="h-3 w-3 text-amber-500" aria-label="Pinned" />
                        )}
                        <span className="ml-auto text-[10.5px] text-slate-400">
                          {formatTime(msg.createdAt)}
                          {msg.editedAt ? " · edited" : ""}
                        </span>
                      </div>

                      {/* Threaded Reply Quote */}
                      {msg.replyTo && (
                        <button
                          type="button"
                          onClick={() => jumpToMessage(msg.replyTo!.id)}
                          className="mt-1 flex w-full items-center gap-1.5 rounded-lg border-l-2 border-slate-300 bg-slate-100/70 px-2 py-1 text-left text-[11px] text-slate-600 hover:bg-slate-100"
                        >
                          <CornerUpLeft className="h-3 w-3 shrink-0 text-slate-400" />
                          <span className="font-semibold text-slate-700">
                            {msg.replyTo.authorName}:
                          </span>
                          <span className="truncate">{msg.replyTo.text}</span>
                        </button>
                      )}

                      {/* Inline Edit Mode or Message Text */}
                      {isEditing ? (
                        <div className="mt-1.5 space-y-1.5">
                          <textarea
                            autoFocus
                            rows={2}
                            maxLength={600}
                            value={editDraft}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                saveEdit(msg.id);
                              } else if (e.key === "Escape") {
                                setEditingId(null);
                              }
                            }}
                            className="w-full rounded-lg border border-blue-400 bg-white px-2.5 py-1.5 text-xs outline-none"
                          />
                          <div className="flex gap-1.5">
                            <button
                              type="button"
                              onClick={() => saveEdit(msg.id)}
                              className="rounded-md bg-slate-900 px-2.5 py-1 text-[11px] font-semibold text-white"
                            >
                              Save
                            </button>
                            <button
                              type="button"
                              onClick={() => setEditingId(null)}
                              className="rounded-md bg-slate-100 px-2.5 py-1 text-[11px] font-semibold text-slate-600"
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      ) : (
                        <p className="mt-0.5 whitespace-pre-wrap break-words text-[13px] leading-[1.45] text-slate-700">
                          {msg.text}
                        </p>
                      )}

                      {/* Accountability Price Snapshot Tag (real price at post time!) */}
                      {msg.priceSnapshot && !isEditing && (
                        <div className="mt-1 flex flex-wrap items-center gap-2 font-mono-num text-[10px] text-slate-400">
                          <span>Posted @ {formatMoney(msg.priceSnapshot, spec)}</span>
                          {deltaSincePct !== null && Math.abs(deltaSincePct) >= 0.01 && (
                            <span
                              className={`font-semibold ${
                                deltaSincePct >= 0 ? "text-emerald-600" : "text-rose-600"
                              }`}
                            >
                              {deltaSincePct >= 0 ? "+" : ""}
                              {deltaSincePct.toFixed(2)}% since
                            </span>
                          )}
                        </div>
                      )}

                      {/* Real Per-User Reaction Pills */}
                      {msg.reactions.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {msg.reactions.map((r) => (
                            <button
                              key={r.emoji}
                              type="button"
                              onClick={() =>
                                toggleReaction(msg.id, r.emoji as (typeof QUICK_REACTIONS)[number])
                              }
                              className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] transition ${
                                r.reactedByMe
                                  ? "border-blue-300 bg-blue-50 text-blue-700"
                                  : "border-slate-200 bg-white text-slate-600 hover:border-slate-300"
                              }`}
                            >
                              <span>{r.emoji}</span>
                              <span className="font-mono-num font-semibold">{r.count}</span>
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Floating Unread Jump-to-Latest Pill */}
        {!atBottom && (
          <button
            type="button"
            onClick={() => scrollToBottom(true)}
            className="absolute right-4 bottom-3 inline-flex items-center gap-1 rounded-full bg-slate-900 px-3 py-1.5 text-[11px] font-semibold text-white shadow-lg transition hover:bg-slate-800"
          >
            <ArrowDown className="h-3 w-3" />
            {unreadCount > 0 ? `${unreadCount} new` : "Latest"}
          </button>
        )}
      </div>

      {/* Real-Time Typing Indicator */}
      {typers.length > 0 && (
        <div className="shrink-0 border-t border-slate-100 px-4 py-1 text-[11px] text-slate-500">
          {typers.slice(0, 2).join(", ")} {typers.length > 1 ? "are" : "is"} typing…
        </div>
      )}

      {/* Modern Composer Card */}
      <div className="relative shrink-0 border-t border-slate-200 bg-slate-50/70 p-3">
        {chatError && (
          <div className="mb-2 rounded-lg bg-rose-50 px-2.5 py-1 text-[11px] font-medium text-rose-700">
            {chatError}
          </div>
        )}

        {replyTo && (
          <div className="mb-2 flex items-center justify-between gap-2 rounded-lg border border-blue-200 bg-blue-50/70 px-2.5 py-1.5 text-[11px]">
            <div className="min-w-0 truncate text-blue-900">
              <span className="font-semibold">Replying to {replyTo.authorName}:</span>{" "}
              {replyTo.text}
            </div>
            <button
              type="button"
              onClick={() => setReplyTo(null)}
              className="text-blue-500 hover:text-blue-800"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {emojiOpen && (
          <div className="absolute bottom-[calc(100%-4px)] left-3 z-30 flex flex-wrap gap-1 rounded-xl border border-slate-200 bg-white p-2 shadow-lg">
            {COMPOSER_EMOJIS.map((em) => (
              <button
                key={em}
                type="button"
                onClick={() => {
                  setDraft((d) => `${d}${em}`);
                  setEmojiOpen(false);
                  textareaRef.current?.focus();
                }}
                className="rounded-lg px-1.5 py-1 text-base transition hover:bg-slate-100"
              >
                {em}
              </button>
            ))}
          </div>
        )}

        <div className="rounded-2xl border border-slate-200 bg-white p-2 shadow-xs focus-within:border-slate-400 focus-within:ring-2 focus-within:ring-slate-900/5">
          <textarea
            ref={textareaRef}
            rows={1}
            maxLength={600}
            value={draft}
            onChange={(e) => handleDraftChange(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                sendMessage();
              }
            }}
            placeholder={`Message #${spec.displaySymbol.toLowerCase()}… (Enter to send, @ai for summary)`}
            className="max-h-24 w-full resize-none bg-transparent px-1.5 py-1 text-[13px] text-slate-900 placeholder:text-slate-400 outline-none"
          />

          <div className="mt-1.5 flex items-center justify-between gap-2 border-t border-slate-100 pt-1.5">
            <div className="flex flex-wrap items-center gap-1">
              {(["BULL", "BEAR"] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => setStance((prev) => (prev === s ? null : s))}
                  className={`rounded-md px-2 py-0.5 text-[10.5px] font-bold transition ${
                    stance === s
                      ? s === "BULL"
                        ? "bg-emerald-600 text-white"
                        : "bg-rose-600 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {s === "BULL" ? "Bull" : "Bear"}
                </button>
              ))}
              <button
                type="button"
                onClick={() => {
                  setDraft((d) =>
                    `${d}${d && !d.endsWith(" ") ? " " : ""}${spec.displaySymbol} @ ${formatMoney(currentPrice, spec)} `
                  );
                  textareaRef.current?.focus();
                }}
                title="Insert live price"
                className="inline-flex items-center gap-0.5 rounded-md bg-slate-100 px-1.5 py-0.5 text-[10.5px] font-semibold text-slate-600 hover:bg-slate-200"
              >
                <DollarSign className="h-3 w-3" />
                Price
              </button>
              <button
                type="button"
                onClick={() => setEmojiOpen((v) => !v)}
                aria-label="Emoji picker"
                className="rounded-md p-1 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
              >
                <Smile className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => {
                  setDraft((d) => (d.toLowerCase().startsWith("@ai") ? d : `@AI ${d}`));
                  textareaRef.current?.focus();
                }}
                className="rounded-md bg-indigo-50 px-1.5 py-0.5 text-[10.5px] font-bold text-indigo-700 hover:bg-indigo-100"
              >
                @AI
              </button>
            </div>

            <div className="flex items-center gap-2">
              {draft.length > 0 && (
                <span className="font-mono-num text-[10px] text-slate-400">
                  {draft.length}/600
                </span>
              )}
              <button
                type="button"
                disabled={sending || !draft.trim()}
                onClick={sendMessage}
                aria-label="Send message"
                className="flex h-7 w-7 items-center justify-center rounded-lg bg-slate-900 text-white transition hover:bg-slate-800 disabled:opacity-35"
              >
                <SendHorizontal className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        </div>
      </div>
    </aside>
  );
}
