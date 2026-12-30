"use client";

import { Newspaper } from "lucide-react";
import type { InstrumentSpec } from "@/lib/core/types";
import type { ClearAiSummary, ClearHorizonTarget } from "@/lib/quant/horizons";
import type { DeepResearchBundle } from "@/lib/research/deep-signals";
import { formatMoney } from "@/lib/market/instruments";

interface AiForecastCardProps {
  spec: InstrumentSpec;
  summary: ClearAiSummary;
  research: DeepResearchBundle | null;
  selectedHorizonId: ClearHorizonTarget["id"];
  onSelectHorizon: (id: ClearHorizonTarget["id"]) => void;
  onOpenResearch: (tab?: "RESEARCH" | "STATS" | "MATH") => void;
}

const HORIZON_EMOJI: Record<ClearHorizonTarget["id"], string> = {
  "15s": "⚡",
  "1m": "⏱️",
  "1h": "🕐",
  "1d": "📅",
  "7d": "🗓️",
};

const SHORT_LABEL: Record<ClearHorizonTarget["id"], string> = {
  "15s": "15 sec",
  "1m": "1 min",
  "1h": "1 hour",
  "1d": "1 day",
  "7d": "7 days",
};

export function AiForecastCard({
  spec,
  summary,
  research,
  selectedHorizonId,
  onSelectHorizon,
  onOpenResearch,
}: AiForecastCardProps) {
  const selected =
    summary.horizons.find((h) => h.id === selectedHorizonId) ?? summary.horizons[2]!;
  const isUp = selected.direction === "UP";
  const isDown = selected.direction === "DOWN";
  const emoji = isUp ? "🚀" : isDown ? "⚠️" : "⚖️";
  const verdictBig = isUp ? "GOING UP" : isDown ? "DIP RISK" : "MIXED · WAIT";
  const moveSign = selected.movePct >= 0 ? "+" : "";

  const wrapTone = isUp
    ? "border-emerald-200 bg-gradient-to-r from-emerald-50 via-white to-white"
    : isDown
      ? "border-rose-200 bg-gradient-to-r from-rose-50 via-white to-white"
      : "border-slate-200 bg-white";

  const pillTone = isUp
    ? "bg-emerald-600 text-white"
    : isDown
      ? "bg-rose-600 text-white"
      : "bg-slate-800 text-white";

  return (
    <div className={`shrink-0 rounded-2xl border p-3 shadow-xs ${wrapTone}`}>
      {/* Big Verdict Row */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-2xl leading-none">{emoji}</span>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className={`rounded-full px-2.5 py-0.5 text-[10.5px] font-extrabold tracking-wide ${pillTone}`}>
                AI: {verdictBig}
              </span>
              {research && (
                <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[9.5px] font-bold text-slate-600">
                  {research.convictionLabel}
                </span>
              )}
              <span className="font-mono-num text-base font-extrabold text-slate-900">
                → {formatMoney(selected.targetPrice, spec)}
              </span>
              <span
                className={`font-mono-num text-xs font-bold ${
                  selected.movePct >= 0 ? "text-emerald-600" : "text-rose-600"
                }`}
              >
                ({moveSign}
                {selected.movePct.toFixed(2)}% in {SHORT_LABEL[selected.id]})
              </span>
            </div>
            <div className="mt-0.5 truncate text-[11px] text-slate-600">
              {research ? research.headlineReason : `Range ${formatMoney(selected.lowPrice, spec)}–${formatMoney(selected.highPrice, spec)}`}
            </div>
          </div>
        </div>

        <div
          className={`shrink-0 rounded-xl px-3 py-1.5 text-center ${
            isUp
              ? "bg-emerald-100 text-emerald-800"
              : isDown
                ? "bg-rose-100 text-rose-800"
                : "bg-slate-100 text-slate-700"
          }`}
        >
          <div className="font-mono-num text-lg font-extrabold leading-none">
            {selected.probUpPct}%
          </div>
          <div className="mt-0.5 text-[9px] font-bold uppercase tracking-wider">
            Chance Up
          </div>
        </div>
      </div>

      {/* 5 Clickable Horizon Tiles */}
      <div className="mt-2 grid grid-cols-5 gap-1.5">
        {summary.horizons.map((h) => {
          const active = h.id === selectedHorizonId;
          const up = h.movePct >= 0;
          return (
            <button
              key={h.id}
              type="button"
              onClick={() => onSelectHorizon(h.id)}
              className={`rounded-xl border px-2 py-1.5 text-left transition ${
                active
                  ? "border-slate-900 bg-slate-900 text-white"
                  : "border-slate-200 bg-white text-slate-900 hover:bg-slate-50"
              }`}
            >
              <div className="flex items-center justify-between text-[10px] font-bold">
                <span>
                  {HORIZON_EMOJI[h.id]} {SHORT_LABEL[h.id]}
                </span>
                <span
                  className={`font-mono-num ${
                    active
                      ? "text-emerald-300"
                      : h.probUpPct >= 54
                        ? "text-emerald-600"
                        : h.probUpPct <= 46
                          ? "text-rose-600"
                          : "text-slate-500"
                  }`}
                >
                  {h.probUpPct}%
                </span>
              </div>
              <div className="font-mono-num mt-0.5 truncate text-xs font-extrabold">
                {formatMoney(h.targetPrice, spec)}
              </div>
              <div
                className={`font-mono-num text-[10px] font-semibold ${
                  active
                    ? up
                      ? "text-emerald-300"
                      : "text-rose-300"
                    : up
                      ? "text-emerald-600"
                      : "text-rose-600"
                }`}
              >
                {up ? "+" : ""}
                {h.movePct.toFixed(2)}%
              </div>
            </button>
          );
        })}
      </div>

      {/* Live Factor Sentiment Emoji Strip + 1-Click Deep News & Research */}
      <div className="mt-2 flex flex-wrap items-center justify-between gap-2 text-[10.5px] text-slate-500">
        <div className="flex flex-wrap items-center gap-1.5">
          {research ? (
            research.factors.map((f) => (
              <button
                key={f.id}
                type="button"
                onClick={() => onOpenResearch("RESEARCH")}
                title={`${f.label}: ${f.summary} — ${f.detail}`}
                className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 font-semibold text-slate-700 transition hover:bg-slate-200"
              >
                <span>{f.emoji}</span>
                <span>{f.statusEmoji}</span>
              </button>
            ))
          ) : (
            <span className="font-mono-num">
              🛡️ {formatMoney(summary.supportPrice, spec)} · 🚧 {formatMoney(summary.resistancePrice, spec)}
            </span>
          )}
        </div>

        <button
          type="button"
          onClick={() => onOpenResearch("RESEARCH")}
          className="inline-flex items-center gap-1 rounded-full bg-slate-900 px-2.5 py-0.5 text-[10.5px] font-bold text-white transition hover:bg-slate-800"
        >
          <Newspaper className="h-3 w-3" />
          News &amp; Research{research && research.news.length > 0 ? ` (${research.news.length})` : ""}
        </button>
      </div>
    </div>
  );
}
