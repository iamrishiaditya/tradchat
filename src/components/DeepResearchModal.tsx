"use client";

import { useEffect, useState } from "react";
import { ExternalLink, X } from "lucide-react";
import type { InstrumentSpec, QuantSnapshot } from "@/lib/core/types";
import type { LiveChartSeries } from "@/lib/market/global-market";
import type { DeepResearchBundle } from "@/lib/research/deep-signals";
import { formatMoney } from "@/lib/market/instruments";
import { DeepMathLab } from "./DeepMathLab";

interface DeepResearchModalProps {
  open: boolean;
  onClose: () => void;
  spec: InstrumentSpec;
  chart: LiveChartSeries;
  snapshot: QuantSnapshot;
  research: DeepResearchBundle | null;
  initialTab?: "RESEARCH" | "STATS" | "MATH";
}

function formatVol(vol: number): string {
  if (!Number.isFinite(vol) || vol <= 0) return "—";
  if (vol >= 1_000_000_000) return `${(vol / 1_000_000_000).toFixed(2)}B`;
  if (vol >= 1_000_000) return `${(vol / 1_000_000).toFixed(2)}M`;
  if (vol >= 1_000) return `${(vol / 1_000).toFixed(1)}K`;
  return String(Math.round(vol));
}

function ageLabel(ts: number): string {
  const min = Math.max(1, Math.floor((Date.now() - ts) / 60_000));
  if (min < 60) return `${min}m ago`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr}h ago`;
  return `${Math.floor(hr / 24)}d ago`;
}

export function DeepResearchModal({
  open,
  onClose,
  spec,
  chart,
  snapshot,
  research,
  initialTab = "RESEARCH",
}: DeepResearchModalProps) {
  const [tab, setTab] = useState<"RESEARCH" | "STATS" | "MATH">(initialTab);

  useEffect(() => {
    if (open) setTab(initialTab);
  }, [open, initialTab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4 backdrop-blur-[2px]"
      role="dialog"
      aria-modal="true"
      aria-label="Deep AI Research, News, Stats, and Math"
    >
      <div className="flex max-h-[86vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 px-5 py-3">
          <div className="flex flex-wrap items-center gap-3">
            <h2 className="text-sm font-bold text-slate-900">
              {spec.displaySymbol} Deep Research
            </h2>
            <div className="flex gap-1 rounded-lg bg-slate-100 p-0.5 text-xs font-semibold">
              {[
                { id: "RESEARCH", label: "📰 News & Signals" },
                { id: "STATS", label: "Key Stats" },
                { id: "MATH", label: "Deep Math" },
              ].map((t) => (
                <button
                  key={t.id}
                  type="button"
                  onClick={() => setTab(t.id as "RESEARCH" | "STATS" | "MATH")}
                  className={`rounded-md px-3 py-1 transition ${
                    tab === t.id ? "bg-white text-slate-900 shadow-xs" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <button
            type="button"
            aria-label="Close"
            onClick={onClose}
            className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="overflow-y-auto p-5">
          {tab === "RESEARCH" && research && (
            <div className="space-y-4">
              {/* Multi-Factor Conviction Banner */}
              <div
                className={`rounded-2xl border p-4 ${
                  research.convictionLabel === "HIGH CONVICTION"
                    ? research.compositeScore >= 0
                      ? "border-emerald-200 bg-emerald-50/70"
                      : "border-rose-200 bg-rose-50/70"
                    : research.convictionLabel === "MODERATE EDGE"
                      ? "border-blue-200 bg-blue-50/60"
                      : "border-slate-200 bg-slate-50"
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="rounded-full bg-slate-900 px-2.5 py-0.5 text-[10.5px] font-bold text-white">
                      {research.convictionLabel}
                    </span>
                    <span className="font-mono-num text-xs font-bold text-slate-700">
                      Score {research.compositeScore >= 0 ? "+" : ""}
                      {research.compositeScore}/100
                    </span>
                  </div>
                  <span className="text-xs font-semibold text-slate-600">
                    🟢 {research.alignedBullCount} bull · 🔴 {research.alignedBearCount} bear of{" "}
                    {research.totalActiveFactors} factors
                  </span>
                </div>
                <p className="mt-1.5 text-sm font-semibold text-slate-900">
                  {research.headlineReason}
                </p>
                <p className="mt-1 text-[11px] text-slate-500">
                  Short-term single-price moves sit near 50/50. Stronger conviction comes only when live news, real order-book depth, macro index, and multi-timeframe trend align.
                </p>
              </div>

              {/* 6 Live Factor Cards */}
              <div className="grid gap-2.5 sm:grid-cols-2 md:grid-cols-3">
                {research.factors.map((f) => {
                  const pctBar = Math.round(((f.score + 1) / 2) * 100);
                  return (
                    <div
                      key={f.id}
                      className="rounded-xl border border-slate-200 bg-white p-3"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-bold text-slate-800">
                          {f.emoji} {f.label}
                        </span>
                        <span>{f.statusEmoji}</span>
                      </div>
                      <div className="font-mono-num mt-1 text-sm font-bold text-slate-900">
                        {f.summary}
                      </div>
                      <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-rose-100">
                        <div
                          className={`h-full rounded-full ${
                            f.direction === "UP"
                              ? "bg-emerald-500"
                              : f.direction === "DOWN"
                                ? "bg-rose-500"
                                : "bg-slate-400"
                          }`}
                          style={{ width: `${Math.max(8, Math.min(92, pctBar))}%` }}
                        />
                      </div>
                      <div className="mt-1 text-[10.5px] text-slate-500">{f.detail}</div>
                    </div>
                  );
                })}
              </div>

              {/* Live Breaking Headlines */}
              <div>
                <div className="mb-2 flex items-center justify-between">
                  <h3 className="text-xs font-bold uppercase tracking-wide text-slate-700">
                    Live Market News ({research.news.length})
                  </h3>
                  <span className="font-mono-num text-[11px] text-slate-500">
                    Sentiment: {research.newsSentiment >= 0 ? "+" : ""}
                    {research.newsSentiment.toFixed(2)}
                  </span>
                </div>
                {research.news.length === 0 ? (
                  <p className="rounded-xl border border-dashed border-slate-200 py-6 text-center text-xs text-slate-500">
                    No breaking headlines returned right now for {spec.name}.
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 rounded-xl border border-slate-200">
                    {research.news.map((item) => (
                      <a
                        key={item.id}
                        href={item.link}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="flex items-start gap-2.5 px-3.5 py-2.5 transition hover:bg-slate-50"
                      >
                        <span className="mt-0.5 text-sm">{item.emoji}</span>
                        <div className="min-w-0 flex-1">
                          <div className="text-xs font-semibold leading-snug text-slate-900">
                            {item.title}
                          </div>
                          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10.5px] text-slate-500">
                            <span>{item.publisher}</span>
                            <span>·</span>
                            <span>{ageLabel(item.publishedAt)}</span>
                            {item.matchedKeywords.length > 0 && (
                              <span className="rounded bg-slate-100 px-1.5 py-0.2 font-medium text-slate-600">
                                {item.matchedKeywords.join(", ")}
                              </span>
                            )}
                          </div>
                        </div>
                        <ExternalLink className="mt-1 h-3.5 w-3.5 shrink-0 text-slate-400" />
                      </a>
                    ))}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === "STATS" && (
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                {[
                  { label: "Previous Close", val: formatMoney(chart.previousClose, spec) },
                  { label: "Open", val: formatMoney(chart.open, spec) },
                  { label: "High", val: formatMoney(chart.dayHigh, spec) },
                  { label: "Low", val: formatMoney(chart.dayLow, spec) },
                  { label: "Volume", val: formatVol(chart.volume) },
                  { label: "Exchange / Currency", val: `${spec.exchange} · ${spec.currency}` },
                ].map((s) => (
                  <div key={s.label} className="rounded-xl bg-slate-50 p-3">
                    <div className="text-[11px] text-slate-500">{s.label}</div>
                    <div className="font-mono-num mt-0.5 text-sm font-bold text-slate-900">
                      {s.val}
                    </div>
                  </div>
                ))}
              </div>
              {research?.orderBook.source === "BINANCE_L2" && (
                <div className="rounded-xl border border-slate-200 p-3.5 text-xs">
                  <div className="mb-1.5 font-bold text-slate-900">
                    Live Binance Order Book (Top 20 Levels)
                  </div>
                  <div className="flex flex-wrap gap-4 font-mono-num text-slate-700">
                    <span className="text-emerald-700">Bids: {research.orderBook.bidVol}</span>
                    <span className="text-rose-700">Asks: {research.orderBook.askVol}</span>
                    <span>Ratio: {research.orderBook.bidWallRatio}×</span>
                    <span>Spread: {research.orderBook.spreadBps} bps</span>
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === "MATH" && <DeepMathLab spec={spec} snapshot={snapshot} />}
        </div>
      </div>
    </div>
  );
}
