"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  Activity,
  Globe,
  MessageSquare,
  Search,
  Star,
  ThumbsDown,
  ThumbsUp,
  TrendingUp,
  UserCircle2,
  X,
} from "lucide-react";
import type {
  ChatMessage,
  InstrumentSpec,
  PublicRealtimeConfig,
  QuantSnapshot,
  RoomSummary,
  SentimentVoteSummary,
  UserProfile,
} from "@/lib/core/types";
import type {
  ChartRange,
  FastLiveQuote,
  GlobalSearchResult,
  LiveChartSeries,
} from "@/lib/market/global-market";
import type { ClearAiSummary, ClearHorizonTarget } from "@/lib/quant/horizons";
import type { DeepResearchBundle } from "@/lib/research/deep-signals";
import { formatMoney } from "@/lib/market/instruments";
import { apiFetch } from "@/lib/platform/api-client";
import { LiveForecastChart } from "./LiveForecastChart";
import { AiForecastCard } from "./AiForecastCard";
import { GroupChatRail } from "./GroupChatRail";
import { DeepResearchModal } from "./DeepResearchModal";
import { AccountModal } from "./AccountModal";

export function TradePulseApp() {
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [activeSymbol, setActiveSymbol] = useState("BTC-USD");
  const [range, setRange] = useState<ChartRange>("1d");
  const [selectedHorizonId, setSelectedHorizonId] = useState<ClearHorizonTarget["id"]>("1h");

  const [activeSpec, setActiveSpec] = useState<InstrumentSpec | null>(null);
  const [chart, setChart] = useState<LiveChartSeries | null>(null);
  const [snapshot, setSnapshot] = useState<QuantSnapshot | null>(null);
  const [aiSummary, setAiSummary] = useState<ClearAiSummary | null>(null);
  const [deepResearch, setDeepResearch] = useState<DeepResearchBundle | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [messagesSyncedAt, setMessagesSyncedAt] = useState<number>(0);
  const [realtimeConfig, setRealtimeConfig] = useState<PublicRealtimeConfig | undefined>(undefined);
  const [myActorId, setMyActorId] = useState<string>("");
  const [sentiment, setSentiment] = useState<SentimentVoteSummary | null>(null);
  const [onlineTraders, setOnlineTraders] = useState(0);

  const [loadingRoom, setLoadingRoom] = useState(true);
  const [roomError, setRoomError] = useState<string | null>(null);
  const [reconnecting, setReconnecting] = useState(false);
  const [priceFlash, setPriceFlash] = useState<"UP" | "DOWN" | null>(null);
  const [lastUpdatedClock, setLastUpdatedClock] = useState("");

  const [detailsOpen, setDetailsOpen] = useState(false);
  const [detailsTab, setDetailsTab] = useState<"RESEARCH" | "STATS" | "MATH">("RESEARCH");
  const [mobileTab, setMobileTab] = useState<"STOCK" | "CHAT" | "EXPLORE">("STOCK");

  const [searchQuery, setSearchQuery] = useState("");
  const [searchResults, setSearchResults] = useState<GlobalSearchResult[]>([]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [searching, setSearching] = useState(false);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  const [user, setUser] = useState<UserProfile | null>(null);
  const [accountOpen, setAccountOpen] = useState(false);

  const lastPriceRef = useRef<number | null>(null);
  const activeSymbolRef = useRef("BTC-USD");
  const prevCloseRef = useRef<number>(0);

  useEffect(() => {
    apiFetch<{ user: UserProfile | null }>("/api/v1/auth/me").then((res) => {
      if (res.ok) setUser(res.data.user);
    });
  }, []);

  const loadTrending = useCallback(async () => {
    const res = await apiFetch<{ rooms: RoomSummary[] }>("/api/v1/rooms");
    if (res.ok) setRooms(res.data.rooms);
  }, []);

  const loadRoom = useCallback(async (sym: string, r: ChartRange, silent = false) => {
    if (!silent) {
      setLoadingRoom(true);
      setRoomError(null);
    }
    const requestStartedAt = Date.now();
    const res = await apiFetch<{
      spec: InstrumentSpec;
      snapshot: QuantSnapshot;
      chart: LiveChartSeries;
      aiSummary: ClearAiSummary;
      deepResearch: DeepResearchBundle;
      messages: ChatMessage[];
      messagesSyncedAt?: number;
      realtime?: PublicRealtimeConfig;
      sentiment: SentimentVoteSummary;
      onlineTraders: number;
      myActorId?: string;
    }>(`/api/v1/rooms/${encodeURIComponent(sym)}?range=${r}`);

    setLoadingRoom(false);
    if (!res.ok) {
      if (!silent) setRoomError(res.error.message);
      else setReconnecting(true);
      return;
    }

    if (activeSymbolRef.current !== sym.toUpperCase()) return;

    setReconnecting(false);
    setRoomError(null);
    setActiveSpec(res.data.spec);
    setSnapshot(res.data.snapshot);
    setChart(res.data.chart);
    setAiSummary(res.data.aiSummary);
    setDeepResearch(res.data.deepResearch);
    setMessages(res.data.messages);
    setMessagesSyncedAt(res.data.messagesSyncedAt ?? requestStartedAt);
    if (res.data.realtime) setRealtimeConfig(res.data.realtime);
    if (res.data.myActorId) setMyActorId(res.data.myActorId);
    setSentiment(res.data.sentiment);
    setOnlineTraders(res.data.onlineTraders);
    prevCloseRef.current = res.data.chart.previousClose;
    lastPriceRef.current = res.data.chart.price;
    setLastUpdatedClock(
      new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    );
  }, []);

  const pollFastQuote = useCallback(async (sym: string) => {
    const prevQ = prevCloseRef.current > 0 ? `?prevClose=${prevCloseRef.current}` : "";
    const res = await apiFetch<{ quote: FastLiveQuote }>(
      `/api/v1/quote/${encodeURIComponent(sym)}${prevQ}`
    );
    if (!res.ok) {
      setReconnecting(true);
      return;
    }
    if (activeSymbolRef.current !== sym.toUpperCase()) return;

    const q = res.data.quote;
    setReconnecting(false);
    setLastUpdatedClock(
      new Date().toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })
    );

    if (lastPriceRef.current !== null && q.price !== lastPriceRef.current) {
      setPriceFlash(q.price > lastPriceRef.current ? "UP" : "DOWN");
      setTimeout(() => setPriceFlash(null), 520);
    }
    lastPriceRef.current = q.price;

    setChart((prev) => {
      if (!prev || prev.symbol !== sym.toUpperCase()) return prev;
      const nextPoints = [...prev.points];
      const nowMs = Date.now();
      const lastPt = nextPoints[nextPoints.length - 1];
      if (prev.range === "1d") {
        if (!lastPt || nowMs - lastPt.ts >= 3500) {
          nextPoints.push({ ts: nowMs, price: q.price, volume: 0 });
          if (nextPoints.length > 420) nextPoints.shift();
        } else {
          nextPoints[nextPoints.length - 1] = { ...lastPt, price: q.price };
        }
      } else if (lastPt) {
        nextPoints[nextPoints.length - 1] = { ...lastPt, price: q.price };
      }

      return {
        ...prev,
        price: q.price,
        change: q.change,
        changePct: q.changePct,
        dayHigh: prev.range === "1d" ? Math.max(prev.dayHigh, q.price) : prev.dayHigh,
        dayLow: prev.range === "1d" ? Math.min(prev.dayLow, q.price) : prev.dayLow,
        lastTradeTs: q.lastTradeTs,
        isMarketLive: q.isMarketLive,
        points: nextPoints,
        updatedAt: nowMs,
      };
    });
  }, []);

  useEffect(() => {
    loadTrending();
    const timer = setInterval(loadTrending, 20_000);
    return () => clearInterval(timer);
  }, [loadTrending]);

  useEffect(() => {
    activeSymbolRef.current = activeSymbol.toUpperCase();
    lastPriceRef.current = null;
    loadRoom(activeSymbol, range, false);
    const roomTimer = setInterval(() => loadRoom(activeSymbol, range, true), 15_000);
    const quoteTimer = setInterval(() => pollFastQuote(activeSymbol), 2_000);
    return () => {
      clearInterval(roomTimer);
      clearInterval(quoteTimer);
    };
  }, [activeSymbol, range, loadRoom, pollFastQuote]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const timer = setTimeout(async () => {
      const res = await apiFetch<{ results: GlobalSearchResult[] }>(
        `/api/v1/search?q=${encodeURIComponent(q)}`
      );
      setSearching(false);
      if (res.ok) setSearchResults(res.data.results);
    }, 220);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    const onClickOutside = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) {
        setSearchOpen(false);
      }
    };
    document.addEventListener("mousedown", onClickOutside);
    return () => document.removeEventListener("mousedown", onClickOutside);
  }, []);

  const openStock = (symbol: string) => {
    const next = symbol.toUpperCase();
    setSearchOpen(false);
    setSearchQuery("");
    setMobileTab("STOCK");
    setRoomError(null);
    if (next === activeSymbol && range === "1d") {
      loadRoom(next, "1d", false);
      return;
    }
    activeSymbolRef.current = next;
    setActiveSymbol(next);
    setRange("1d");
  };

  // Close Stats & Math modal cleanly on Escape
  useEffect(() => {
    if (!detailsOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setDetailsOpen(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [detailsOpen]);

  const handleVote = async (stance: "BULL" | "BEAR" | "WATCH") => {
    const res = await apiFetch<{ sentiment: SentimentVoteSummary }>(
      `/api/v1/rooms/${encodeURIComponent(activeSymbol)}/vote`,
      {
        method: "POST",
        body: JSON.stringify({ stance }),
      }
    );
    if (res.ok) setSentiment(res.data.sentiment);
  };

  const handleFollow = async () => {
    if (!user) {
      setAccountOpen(true);
      return;
    }
    const res = await apiFetch<{ user: UserProfile }>("/api/v1/watchlist", {
      method: "POST",
      body: JSON.stringify({ symbol: activeSymbol }),
    });
    if (res.ok) setUser(res.data.user);
  };

  const isFollowed = user?.watchlist.includes(activeSymbol) ?? false;
  const totalVotes = (sentiment?.bullCount ?? 0) + (sentiment?.bearCount ?? 0);
  const bullPct = totalVotes > 0 ? Math.round(((sentiment?.bullCount ?? 0) / totalVotes) * 100) : 50;
  const isUp = (chart?.change ?? 0) >= 0;

  return (
    /* Locked SINGLE-SCREEN cockpit on desktop (zero outer page scroll!) */
    <div className="flex min-h-screen flex-col bg-[var(--bg-canvas)] text-[var(--ink-primary)] pb-14 lg:h-screen lg:overflow-hidden lg:pb-0">
      {/* Compact Header (48px) */}
      <header className="shrink-0 border-b border-[var(--border-subtle)] bg-white">
        <div className="mx-auto flex h-12 max-w-[1480px] items-center justify-between gap-3 px-4">
          <button
            type="button"
            onClick={() => openStock("BTC-USD")}
            className="flex shrink-0 items-center gap-2 text-left"
          >
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-[#008069] text-white">
              <Activity className="h-4 w-4 stroke-[2.5]" />
            </div>
            <span className="hidden text-sm font-extrabold tracking-tight sm:inline">
              TradChat
            </span>
          </button>

          {/* Worldwide Stock Search */}
          <div ref={searchWrapRef} className="relative flex-1 max-w-xl">
            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--ink-muted)]" />
            <input
              type="text"
              value={searchQuery}
              onFocus={() => setSearchOpen(true)}
              onChange={(e) => {
                setSearchQuery(e.target.value);
                setSearchOpen(true);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && searchResults[0]) {
                  openStock(searchResults[0].symbol);
                } else if (e.key === "Escape") {
                  setSearchOpen(false);
                }
              }}
              placeholder="Search any stock or crypto worldwide..."
              className="w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] py-1.5 pr-8 pl-9 text-xs text-[var(--ink-primary)] placeholder:text-[var(--ink-muted)] outline-none transition focus:border-[#008069] focus:bg-white focus:ring-2 focus:ring-emerald-100"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => {
                  setSearchQuery("");
                  setSearchResults([]);
                }}
                aria-label="Clear search"
                className="absolute top-1/2 right-2.5 -translate-y-1/2 text-[var(--ink-muted)] hover:text-[var(--ink-primary)]"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}

            {searchOpen && searchQuery.trim().length > 0 && (
              <div className="absolute top-full left-0 right-0 z-50 mt-1.5 overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-white shadow-xl">
                {searching ? (
                  <div className="px-4 py-3 text-xs text-[var(--ink-muted)]">
                    Searching global exchanges…
                  </div>
                ) : searchResults.length === 0 ? (
                  <div className="px-4 py-3 text-xs text-[var(--ink-muted)]">
                    No matches for &ldquo;{searchQuery}&rdquo;.
                  </div>
                ) : (
                  <div className="max-h-[300px] divide-y divide-gray-100 overflow-y-auto">
                    {searchResults.map((item) => (
                      <button
                        key={item.symbol}
                        type="button"
                        onClick={() => openStock(item.symbol)}
                        className="flex w-full items-center justify-between gap-3 px-4 py-2 text-left transition hover:bg-[var(--bg-hover)]"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-xs font-bold text-[var(--ink-primary)]">
                              {item.symbol}
                            </span>
                            <span className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--ink-secondary)]">
                              {item.exchange}
                            </span>
                          </div>
                          <div className="truncate text-[11px] text-[var(--ink-muted)]">{item.name}</div>
                        </div>
                        <span className="shrink-0 text-[10.5px] font-semibold text-[var(--ink-muted)]">
                          {item.countryCode}
                        </span>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setAccountOpen(true)}
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-white px-2.5 py-1 text-xs font-semibold text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
          >
            <UserCircle2 className="h-3.5 w-3.5 text-[var(--ink-secondary)]" />
            <span className="hidden sm:inline">{user ? `@${user.handle}` : "Sign in"}</span>
          </button>
        </div>
      </header>

      {/* Slim Global Popular Strip (36px) */}
      <div className="shrink-0 border-b border-[var(--border-subtle)] bg-white">
        <div className="mx-auto flex h-9 max-w-[1480px] items-center gap-1.5 overflow-x-auto px-4">
          <span className="inline-flex shrink-0 items-center gap-1 text-[10.5px] font-semibold text-[var(--ink-muted)]">
            <Globe className="h-3 w-3" />
          </span>
          {rooms.map((r) => {
            const active = r.spec.symbol === activeSymbol;
            const up = r.changePct >= 0;
            return (
              <button
                key={r.spec.symbol}
                type="button"
                onClick={() => openStock(r.spec.symbol)}
                className={`inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[11px] transition ${
                  active
                    ? "border-gray-900 bg-gray-900 text-white"
                    : "border-[var(--border-subtle)] bg-white text-[var(--ink-primary)] hover:bg-[var(--bg-hover)]"
                }`}
              >
                <span className="font-bold">{r.spec.displaySymbol}</span>
                <span
                  className={`font-mono-num text-[10px] font-semibold ${
                    active ? "text-gray-200" : up ? "text-emerald-600" : "text-rose-600"
                  }`}
                >
                  {up ? "+" : ""}
                  {r.changePct.toFixed(2)}%
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Mobile Explore View */}
      {mobileTab === "EXPLORE" && (
        <main className="mx-auto w-full max-w-[1480px] flex-1 p-3 lg:hidden">
          <h2 className="mb-2 text-sm font-bold">Popular Worldwide</h2>
          <div className="divide-y divide-gray-100 rounded-2xl border border-[var(--border-subtle)] bg-white">
            {rooms.map((r) => {
              const up = r.changePct >= 0;
              return (
                <button
                  key={r.spec.symbol}
                  type="button"
                  onClick={() => openStock(r.spec.symbol)}
                  className="flex w-full items-center justify-between px-4 py-2.5 text-left"
                >
                  <div>
                    <div className="text-sm font-bold">
                      {r.spec.displaySymbol}
                      <span className="ml-2 text-xs font-normal text-[var(--ink-muted)]">
                        {r.spec.exchange}
                      </span>
                    </div>
                    <div className="text-xs text-[var(--ink-muted)]">{r.spec.name}</div>
                  </div>
                  <div className="text-right font-mono-num">
                    <div className="text-sm font-bold">
                      {r.spec.currencySymbol}
                      {r.price.toFixed(r.spec.decimals)}
                    </div>
                    <div className={`text-xs font-semibold ${up ? "text-emerald-600" : "text-rose-600"}`}>
                      {up ? "+" : ""}
                      {r.changePct.toFixed(2)}%
                    </div>
                  </div>
                </button>
              );
            })}
          </div>
        </main>
      )}

      {/* Single-Screen Main Cockpit — NO OUTER SCROLLBAR on desktop */}
      <main className="mx-auto grid w-full max-w-[1480px] flex-1 gap-3 p-3 lg:min-h-0 lg:grid-cols-[minmax(0,1.24fr)_minmax(420px,0.86fr)] lg:overflow-hidden">
        {/* LEFT COLUMN: Stock Header + HUGE Fun Graph + Clear AI Card */}
        <section
          className={`${
            mobileTab === "STOCK" ? "flex" : "hidden"
          } min-h-0 flex-col gap-2.5 lg:flex lg:overflow-hidden`}
        >
          {roomError && !chart ? (
            <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-white p-8 text-center">
              <p className="text-sm font-semibold text-[var(--ink-primary)]">{roomError}</p>
              <div className="mt-4 flex gap-2">
                <button
                  type="button"
                  onClick={() => loadRoom(activeSymbol, range, false)}
                  className="rounded-full bg-[#008069] px-4 py-1.5 text-xs font-semibold text-white"
                >
                  Retry {activeSymbol}
                </button>
                <button
                  type="button"
                  onClick={() => openStock("BTC-USD")}
                  className="rounded-full border border-[var(--border-strong)] px-4 py-1.5 text-xs font-semibold"
                >
                  Open BTC-USD
                </button>
              </div>
            </div>
          ) : !activeSpec || !chart || !snapshot || !aiSummary ? (
            <div className="flex flex-1 items-center justify-center rounded-2xl border border-[var(--border-subtle)] bg-white text-sm text-[var(--ink-muted)]">
              Loading {activeSymbol}…
            </div>
          ) : (
            <>
              {/* Compact Stock Header Row */}
              <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 px-0.5">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="truncate text-lg font-extrabold tracking-tight sm:text-xl">
                      {activeSpec.name}
                    </h1>
                    <span className="rounded-md bg-gray-200/80 px-1.5 py-0.5 text-[10px] font-bold text-gray-700">
                      {activeSpec.symbol}
                    </span>
                    <button
                      type="button"
                      onClick={handleFollow}
                      title={isFollowed ? "Unfollow" : "Follow"}
                      className="rounded-full p-1 text-gray-400 hover:bg-white hover:text-amber-500"
                    >
                      <Star className={`h-4 w-4 ${isFollowed ? "fill-amber-400 text-amber-400" : ""}`} />
                    </button>
                  </div>
                  <div className="flex items-center gap-2 text-[11px] text-[var(--ink-muted)]">
                    <span>{activeSpec.exchange}</span>
                    <span>·</span>
                    <span className="inline-flex items-center gap-1">
                      <span
                        className={`h-2 w-2 rounded-full ${
                          reconnecting
                            ? "bg-amber-400"
                            : chart.isMarketLive
                              ? "bg-emerald-500 live-pulse"
                              : "bg-gray-400"
                        }`}
                      />
                      <span className={chart.isMarketLive && !reconnecting ? "font-bold text-emerald-700" : ""}>
                        {reconnecting
                          ? "Reconnecting…"
                          : chart.isMarketLive
                            ? "Live"
                            : chart.source === "LIVE"
                              ? "Market closed"
                              : "Demo"}
                      </span>
                      {lastUpdatedClock && !reconnecting && (
                        <span className="font-mono-num">· {lastUpdatedClock}</span>
                      )}
                    </span>
                  </div>
                </div>

                {/* Big Price + Quick Mood Vote */}
                <div className="flex items-center gap-3">
                  <div className="hidden items-center gap-1 md:flex">
                    <button
                      type="button"
                      onClick={() => handleVote("BULL")}
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-bold transition ${
                        sentiment?.myVote === "BULL"
                          ? "bg-emerald-600 text-white"
                          : "bg-white text-gray-700 ring-1 ring-gray-200 hover:bg-emerald-50"
                      }`}
                    >
                      <ThumbsUp className="h-3 w-3" /> {bullPct}%
                    </button>
                    <button
                      type="button"
                      onClick={() => handleVote("BEAR")}
                      className={`inline-flex items-center gap-1 rounded-full px-2 py-1 text-[11px] font-bold transition ${
                        sentiment?.myVote === "BEAR"
                          ? "bg-rose-600 text-white"
                          : "bg-white text-gray-700 ring-1 ring-gray-200 hover:bg-rose-50"
                      }`}
                    >
                      <ThumbsDown className="h-3 w-3" />
                    </button>
                  </div>

                  <div className="text-right">
                    <div
                      className={`font-mono-num rounded-lg px-2 py-0.5 text-xl font-extrabold leading-tight tracking-tight transition-colors duration-300 sm:text-2xl ${
                        priceFlash === "UP"
                          ? "bg-emerald-100 text-emerald-700"
                          : priceFlash === "DOWN"
                            ? "bg-rose-100 text-rose-700"
                            : "text-[var(--ink-primary)]"
                      }`}
                    >
                      {formatMoney(chart.price, activeSpec)}
                    </div>
                    <div
                      className={`font-mono-num text-[11px] font-bold ${
                        isUp ? "text-emerald-600" : "text-rose-600"
                      }`}
                    >
                      {isUp ? "+" : ""}
                      {chart.change.toFixed(activeSpec.decimals)} ({isUp ? "+" : ""}
                      {chart.changePct.toFixed(2)}%) {range === "1d" ? "today" : range.toUpperCase()}
                    </div>
                  </div>
                </div>
              </div>

              {/* Flex-Growing Hero Animated Graph (fills the single screen!) */}
              <LiveForecastChart
                spec={activeSpec}
                chart={chart}
                aiSummary={aiSummary}
                selectedHorizonId={selectedHorizonId}
                range={range}
                onChangeRange={setRange}
                priceFlash={priceFlash}
                loading={loadingRoom}
              />

              {/* Bold, Crystal-Clear AI Forecast Card at Left Bottom */}
              <AiForecastCard
                spec={activeSpec}
                summary={aiSummary}
                research={deepResearch}
                selectedHorizonId={selectedHorizonId}
                onSelectHorizon={setSelectedHorizonId}
                onOpenResearch={(t = "RESEARCH") => {
                  setDetailsTab(t);
                  setDetailsOpen(true);
                }}
              />
            </>
          )}
        </section>

        {/* RIGHT COLUMN: Full-Height Modern Real-Time Community Chat */}
        <div
          className={`${
            mobileTab === "CHAT" ? "flex" : "hidden"
          } min-h-0 flex-col lg:flex lg:overflow-hidden`}
        >
          {activeSpec && chart ? (
            <GroupChatRail
              key={activeSpec.symbol}
              spec={activeSpec}
              currentPrice={chart.price}
              initialMessages={messages}
              messagesSyncedAt={messagesSyncedAt}
              realtimeConfig={realtimeConfig}
              initialOnlineCount={onlineTraders}
              initialActorId={myActorId}
              userHandle={user?.handle}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center rounded-2xl border border-slate-200 bg-white text-xs text-slate-400">
              Loading live chat…
            </div>
          )}
        </div>
      </main>

      {/* Mobile Bottom Nav */}
      <nav className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-around border-t border-[var(--border-subtle)] bg-white/95 py-2 backdrop-blur lg:hidden">
        {[
          { id: "EXPLORE", label: "Markets", icon: TrendingUp },
          { id: "STOCK", label: "Live AI", icon: Activity },
          { id: "CHAT", label: "Chat", icon: MessageSquare },
        ].map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            onClick={() => setMobileTab(id as "EXPLORE" | "STOCK" | "CHAT")}
            className={`flex flex-col items-center gap-0.5 px-5 py-0.5 text-[11px] font-semibold ${
              mobileTab === id ? "text-[#008069]" : "text-[var(--ink-muted)]"
            }`}
          >
            <Icon className="h-4 w-4" />
            {label}
          </button>
        ))}
      </nav>

      {/* Clean On-Demand Deep Research, News, Stats & Math Modal */}
      {activeSpec && chart && snapshot && (
        <DeepResearchModal
          open={detailsOpen}
          onClose={() => setDetailsOpen(false)}
          spec={activeSpec}
          chart={chart}
          snapshot={snapshot}
          research={deepResearch}
          initialTab={detailsTab}
        />
      )}

      <AccountModal
        open={accountOpen}
        onClose={() => setAccountOpen(false)}
        user={user}
        onUserChange={setUser}
      />
    </div>
  );
}
