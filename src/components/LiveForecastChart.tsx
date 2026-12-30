"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { InstrumentSpec } from "@/lib/core/types";
import type { ChartRange, LiveChartSeries } from "@/lib/market/global-market";
import type { ClearAiSummary, ClearHorizonTarget } from "@/lib/quant/horizons";
import { formatMoney } from "@/lib/market/instruments";
import { computeWalkForwardMarkers } from "@/lib/quant/backtest-markers";

interface LiveForecastChartProps {
  spec: InstrumentSpec;
  chart: LiveChartSeries;
  aiSummary: ClearAiSummary;
  selectedHorizonId: ClearHorizonTarget["id"];
  range: ChartRange;
  onChangeRange: (r: ChartRange) => void;
  priceFlash: "UP" | "DOWN" | null;
  loading?: boolean;
}

const RANGES: { id: ChartRange; label: string }[] = [
  { id: "1d", label: "1D" },
  { id: "5d", label: "5D" },
  { id: "1mo", label: "1M" },
  { id: "6mo", label: "6M" },
  { id: "1y", label: "1Y" },
];

function smoothLinePath(pts: { x: number; y: number }[], tension = 0.24): string {
  if (pts.length === 0) return "";
  if (pts.length === 1) return `M${pts[0]!.x.toFixed(1)},${pts[0]!.y.toFixed(1)}`;
  let d = `M${pts[0]!.x.toFixed(1)},${pts[0]!.y.toFixed(1)}`;
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[Math.max(0, i - 1)]!;
    const p1 = pts[i]!;
    const p2 = pts[i + 1]!;
    const p3 = pts[Math.min(pts.length - 1, i + 2)]!;
    const cp1x = p1.x + (p2.x - p0.x) * tension;
    const cp1y = p1.y + (p2.y - p0.y) * tension;
    const cp2x = p2.x - (p3.x - p1.x) * tension;
    const cp2y = p2.y - (p3.y - p1.y) * tension;
    d += ` C${cp1x.toFixed(1)},${cp1y.toFixed(1)} ${cp2x.toFixed(1)},${cp2y.toFixed(1)} ${p2.x.toFixed(1)},${p2.y.toFixed(1)}`;
  }
  return d;
}

export function LiveForecastChart({
  spec,
  chart,
  aiSummary,
  selectedHorizonId,
  range,
  onChangeRange,
  priceFlash,
  loading = false,
}: LiveForecastChartProps) {
  const [hoverX, setHoverX] = useState<number | null>(null);
  const [animatedTip, setAnimatedTip] = useState<number>(chart.price);
  const animFromRef = useRef<number>(chart.price);
  const animTargetRef = useRef<number>(chart.price);
  const animFrameRef = useRef<number | null>(null);

  useEffect(() => {
    const target = chart.price;
    if (Math.abs(target - animTargetRef.current) < 1e-9) {
      setAnimatedTip(target);
      return;
    }
    animFromRef.current = animatedTip;
    animTargetRef.current = target;
    const startTime = performance.now();
    const durationMs = 420;

    const tick = (now: number) => {
      const t = Math.min(1, (now - startTime) / durationMs);
      const eased = 1 - Math.pow(1 - t, 3);
      setAnimatedTip(animFromRef.current + (target - animFromRef.current) * eased);
      if (t < 1) animFrameRef.current = requestAnimationFrame(tick);
    };

    if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    animFrameRef.current = requestAnimationFrame(tick);
    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [chart.price, chart.symbol]);

  const width = 820;
  const height = 390;
  const pad = { top: 38, right: 98, bottom: 32, left: 16 };
  const plotW = width - pad.left - pad.right;
  const plotH = height - pad.top - pad.bottom;

  const activeHorizon =
    aiSummary.horizons.find((h) => h.id === selectedHorizonId) ?? aiSummary.horizons[2]!;

  const points = useMemo(() => {
    const raw = range === "1d" ? chart.points.slice(-110) : chart.points;
    if (raw.length === 0) return [];
    const copy = [...raw];
    const last = copy[copy.length - 1]!;
    copy[copy.length - 1] = { ...last, price: animatedTip };
    return copy;
  }, [chart.points, range, animatedTip]);

  const isUp = chart.change >= 0;
  const lineColor = isUp ? "#059669" : "#e11d48";
  const aiUp = activeHorizon.direction === "UP";
  const aiDown = activeHorizon.direction === "DOWN";
  const aiColor = aiUp ? "#059669" : aiDown ? "#e11d48" : "#2563eb";
  const aiBg = aiUp ? "#ecfdf5" : aiDown ? "#fff1f2" : "#eff6ff";
  const aiEmoji = aiUp ? "🚀" : aiDown ? "📉" : "⚖️";
  const liveEmoji = priceFlash === "UP" ? "🟢" : priceFlash === "DOWN" ? "🔴" : aiUp ? "📈" : aiDown ? "📉" : "⚡";
  const moodBanner = aiUp
    ? "🚀 Looking Bullish"
    : aiDown
      ? "⚠️ Caution · Dip Risk"
      : "😴 Moving Sideways";

  const layout = useMemo(() => {
    const vals = points.map((p) => p.price);
    vals.push(activeHorizon.lowPrice, activeHorizon.highPrice, activeHorizon.targetPrice);
    if (range === "1d" && chart.previousClose > 0) vals.push(chart.previousClose);

    const rawMin = vals.length > 0 ? Math.min(...vals) : chart.price * 0.99;
    const rawMax = vals.length > 0 ? Math.max(...vals) : chart.price * 1.01;
    const span = Math.max(spec.tickSize * 4, rawMax - rawMin);
    const yMin = rawMin - span * 0.16;
    const yMax = rawMax + span * 0.18;

    const histW = plotW * 0.68;
    const futureW = plotW - histW;
    const nowX = pad.left + histW;
    const endX = pad.left + plotW;

    const xHist = (idx: number) =>
      pad.left + (points.length > 1 ? (idx / (points.length - 1)) * histW : histW);
    const yScale = (price: number) =>
      pad.top + (1 - (price - yMin) / Math.max(1e-9, yMax - yMin)) * plotH;

    // Locate session peak 🔥 and trough 🧊 (excluding final live tip so badges never collide)
    let highIdx = 0;
    let lowIdx = 0;
    const scanEnd = Math.max(1, points.length - 3);
    for (let i = 1; i < scanEnd; i++) {
      if ((points[i]?.price ?? -Infinity) > (points[highIdx]?.price ?? -Infinity)) highIdx = i;
      if ((points[i]?.price ?? Infinity) < (points[lowIdx]?.price ?? Infinity)) lowIdx = i;
    }

    const histCoords = points.map((p, i) => ({ x: xHist(i), y: yScale(p.price) }));
    const pricePath = smoothLinePath(histCoords, 0.24);
    const areaPath =
      histCoords.length > 1
        ? `${pricePath} L${histCoords[histCoords.length - 1]!.x.toFixed(1)},${(pad.top + plotH).toFixed(1)} L${histCoords[0]!.x.toFixed(1)},${(pad.top + plotH).toFixed(1)} Z`
        : "";

    const lastPrice = points[points.length - 1]?.price ?? chart.price;
    const nowY = yScale(lastPrice);
    const targetY = yScale(activeHorizon.targetPrice);
    const hiY = yScale(activeHorizon.highPrice);
    const loY = yScale(activeHorizon.lowPrice);

    // Graceful sqrt(t) uncertainty fan
    const coneSamples = 18;
    const topPts: { x: number; y: number }[] = [];
    const botPts: { x: number; y: number }[] = [];
    const midPts: { x: number; y: number }[] = [];
    for (let s = 0; s <= coneSamples; s++) {
      const f = s / coneSamples;
      const x = nowX + f * futureW;
      const sqrtF = Math.sqrt(f);
      const midP = lastPrice + (activeHorizon.targetPrice - lastPrice) * f;
      const hiP = midP + (activeHorizon.highPrice - activeHorizon.targetPrice) * sqrtF;
      const loP = midP + (activeHorizon.lowPrice - activeHorizon.targetPrice) * sqrtF;
      midPts.push({ x, y: yScale(midP) });
      topPts.push({ x, y: yScale(hiP) });
      botPts.push({ x, y: yScale(loP) });
    }
    const conePath = `${topPts.map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ")} ${[...botPts].reverse().map((pt) => `L${pt.x.toFixed(1)},${pt.y.toFixed(1)}`).join(" ")} Z`;
    const medianPath = smoothLinePath(midPts, 0.25);

    const gridYs = [0.18, 0.5, 0.82].map((r) => ({
      y: pad.top + r * plotH,
      price: yMax - r * (yMax - yMin),
    }));

    // Strictly no-lookahead walk-forward ✅ / ❌ markers on historical points
    const trackRecord = computeWalkForwardMarkers(points, spec.decimals, 8);
    const plottedMarkers = trackRecord.markers.map((m) => ({
      ...m,
      x: xHist(m.index),
      y: yScale(m.price),
    }));

    return {
      nowX,
      endX,
      nowY,
      targetY,
      hiY,
      loY,
      histW,
      futureW,
      xHist,
      yScale,
      pricePath,
      areaPath,
      conePath,
      medianPath,
      gridYs,
      lastPrice,
      highPt: points[highIdx] ? { x: xHist(highIdx), y: yScale(points[highIdx]!.price), price: points[highIdx]!.price } : null,
      lowPt: points[lowIdx] ? { x: xHist(lowIdx), y: yScale(points[lowIdx]!.price), price: points[lowIdx]!.price } : null,
      showPeakLow: points.length >= 12 && highIdx !== lowIdx,
      trackRecord,
      plottedMarkers,
    };
  }, [points, activeHorizon, range, chart.previousClose, chart.price, spec.tickSize, spec.decimals, plotW, plotH, pad.left, pad.top]);

  const hoverInfo = useMemo(() => {
    if (hoverX === null || points.length === 0) return null;
    if (hoverX <= layout.nowX) {
      // Snap tooltip to nearest ✅ / ❌ prediction marker if hovering near one!
      for (const m of layout.plottedMarkers) {
        if (Math.abs(hoverX - m.x) <= 13) {
          return {
            mode: "MARKER" as const,
            x: m.x,
            y: m.y,
            correct: m.correct,
            lbl: `${m.correct ? "✅ RIGHT" : "❌ MISS"} · Called ${m.predictedDir} → Actual ${m.actualMovePct >= 0 ? "+" : ""}${m.actualMovePct.toFixed(2)}%`,
          };
        }
      }
      const rel = Math.max(0, Math.min(1, (hoverX - pad.left) / Math.max(1, layout.histW)));
      const idx = Math.min(points.length - 1, Math.round(rel * (points.length - 1)));
      const pt = points[idx];
      if (!pt) return null;
      const d = new Date(pt.ts);
      const lbl =
        range === "1d"
          ? d.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
          : d.toLocaleDateString([], { month: "short", day: "numeric" });
      return { mode: "HIST" as const, x: layout.xHist(idx), y: layout.yScale(pt.price), price: pt.price, lbl };
    }
    const f = Math.max(0, Math.min(1, (hoverX - layout.nowX) / Math.max(1, layout.futureW)));
    const sqrtF = Math.sqrt(f);
    const est = layout.lastPrice + (activeHorizon.targetPrice - layout.lastPrice) * f;
    const hi = est + (activeHorizon.highPrice - activeHorizon.targetPrice) * sqrtF;
    const lo = est + (activeHorizon.lowPrice - activeHorizon.targetPrice) * sqrtF;
    return {
      mode: "AI" as const,
      x: layout.nowX + f * layout.futureW,
      y: layout.yScale(est),
      est,
      hi,
      lo,
      lbl: `${aiEmoji} AI Forecast (${activeHorizon.label})`,
    };
  }, [hoverX, points, layout, range, activeHorizon, aiEmoji, pad.left]);

  const handleMove = (e: React.MouseEvent<SVGSVGElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    setHoverX(((e.clientX - rect.left) / Math.max(1, rect.width)) * width);
  };

  // Position the bold AI callout cleanly inside the future zone without clipping
  const calloutW = 148;
  const calloutH = 44;
  const calloutX = Math.max(layout.nowX + 10, layout.endX - calloutW - 8);
  const calloutY = Math.max(pad.top + 14, Math.min(pad.top + plotH - calloutH - 18, layout.targetY - calloutH - 10));
  const moveSign = activeHorizon.movePct >= 0 ? "+" : "";

  return (
    <div className="flex min-h-0 flex-1 flex-col rounded-2xl border border-[var(--border-subtle)] bg-white p-3 shadow-xs">
      {/* Fun Top Bar — Big Readable Mood Pill + Timeframe Switcher */}
      <div className="mb-1 flex shrink-0 flex-wrap items-center justify-between gap-2 px-1">
        <div className="flex items-center gap-2">
          <span
            className="inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-bold"
            style={{ backgroundColor: aiBg, color: aiColor }}
          >
            {moodBanner}
          </span>
          {hoverInfo ? (
            <span className="font-mono-num text-xs font-semibold text-[var(--ink-primary)]">
              {hoverInfo.mode === "MARKER"
                ? hoverInfo.lbl
                : hoverInfo.mode === "HIST"
                  ? `${formatMoney(hoverInfo.price, spec)} · ${hoverInfo.lbl}`
                  : `${formatMoney(hoverInfo.est, spec)} (${formatMoney(hoverInfo.lo, spec)}–${formatMoney(hoverInfo.hi, spec)})`}
            </span>
          ) : loading ? (
            <span className="text-[11px] text-[var(--ink-muted)]">Updating…</span>
          ) : layout.trackRecord.totalChecked > 0 ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-slate-100 px-2.5 py-0.5 text-[11px] font-bold text-slate-700">
              🎯 Past calls:{" "}
              <span className="font-mono-num text-emerald-700">
                ✅{layout.trackRecord.correctCount}
              </span>
              <span className="font-mono-num text-rose-600">
                ❌{layout.trackRecord.totalChecked - layout.trackRecord.correctCount}
              </span>
              <span className="font-mono-num text-slate-500">
                ({layout.trackRecord.accuracyPct}%)
              </span>
            </span>
          ) : (
            <span className="hidden text-xs text-[var(--ink-muted)] sm:inline">
              Hover chart to inspect price or AI zone
            </span>
          )}
        </div>

        <div className="flex items-center gap-1">
          {RANGES.map((r) => (
            <button
              key={r.id}
              type="button"
              onClick={() => onChangeRange(r.id)}
              className={`rounded-lg px-2.5 py-1 text-[11px] font-bold transition ${
                range === r.id
                  ? "bg-gray-900 text-white"
                  : "text-[var(--ink-secondary)] hover:bg-[var(--bg-subtle)]"
              }`}
            >
              {r.label}
            </button>
          ))}
        </div>
      </div>

      {/* Hero Full-Height Animated Chart */}
      <div className="relative min-h-0 flex-1 w-full select-none">
        <svg
          viewBox={`0 0 ${width} ${height}`}
          preserveAspectRatio="xMidYMid meet"
          className="h-full w-full"
          onMouseMove={handleMove}
          onMouseLeave={() => setHoverX(null)}
          role="img"
          aria-label={`Animated live chart with AI forecast for ${spec.name}`}
        >
          <defs>
            <linearGradient id="heroAreaGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor={lineColor} stopOpacity="0.24" />
              <stop offset="65%" stopColor={lineColor} stopOpacity="0.06" />
              <stop offset="100%" stopColor={lineColor} stopOpacity="0.0" />
            </linearGradient>
            <linearGradient id="heroConeGrad" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor={aiColor} stopOpacity="0.28" />
              <stop offset="100%" stopColor={aiColor} stopOpacity="0.1" />
            </linearGradient>
            <linearGradient id="heroFutureBg" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor={aiColor} stopOpacity="0.065" />
              <stop offset="100%" stopColor={aiColor} stopOpacity="0.02" />
            </linearGradient>
            <filter id="softLineGlow" x="-10%" y="-20%" width="120%" height="140%">
              <feDropShadow dx="0" dy="3" stdDeviation="3" floodColor={lineColor} floodOpacity="0.28" />
            </filter>
          </defs>

          {/* Subtle background grid */}
          {layout.gridYs.map((g, i) => (
            <g key={i}>
              <line
                x1={pad.left}
                x2={layout.endX}
                y1={g.y}
                y2={g.y}
                stroke="#f1f5f9"
                strokeWidth="1.2"
              />
              <text
                x={layout.endX + 10}
                y={g.y + 4}
                fontSize="11"
                fontWeight="500"
                fill="#94a3b8"
                className="font-mono-num"
              >
                {spec.currencySymbol}
                {g.price.toFixed(spec.decimals)}
              </text>
            </g>
          ))}

          {/* Shaded Future AI Forecast Zone */}
          <rect
            x={layout.nowX}
            y={pad.top}
            width={layout.futureW}
            height={plotH}
            rx="8"
            fill="url(#heroFutureBg)"
          />

          {/* Previous close line on 1D */}
          {range === "1d" && chart.previousClose > 0 && (
            <line
              x1={pad.left}
              x2={layout.nowX}
              y1={layout.yScale(chart.previousClose)}
              y2={layout.yScale(chart.previousClose)}
              stroke="#cbd5e1"
              strokeWidth="1.3"
              strokeDasharray="5 5"
            />
          )}

          {/* Smooth Glowing Historical Price Curve */}
          {layout.areaPath && <path d={layout.areaPath} fill="url(#heroAreaGrad)" />}
          {layout.pricePath && (
            <path
              d={layout.pricePath}
              fill="none"
              stroke={lineColor}
              strokeWidth="3.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              filter="url(#softLineGlow)"
            />
          )}

          {/* Strictly Out-of-Sample Walk-Forward ✅ / ❌ Checkmarks Right on the Curve */}
          {layout.plottedMarkers.map((m) => (
            <g
              key={m.index}
              transform={`translate(${m.x.toFixed(1)}, ${m.y.toFixed(1)})`}
              className="cursor-pointer"
            >
              <circle
                r="7.5"
                fill={m.correct ? "#10b981" : "#f43f5e"}
                stroke="#ffffff"
                strokeWidth="1.8"
                style={{ filter: "drop-shadow(0 1px 2px rgba(0,0,0,0.18))" }}
              />
              <text
                y="3.5"
                textAnchor="middle"
                fontSize="8.5"
                fontWeight="900"
                fill="#ffffff"
              >
                {m.correct ? "✓" : "✕"}
              </text>
            </g>
          ))}

          {/* Fun Peak 🔥 and Low 🧊 Badges on History */}
          {layout.showPeakLow && layout.highPt && (
            <g transform={`translate(${Math.max(pad.left + 32, Math.min(layout.nowX - 48, layout.highPt.x))}, ${Math.max(pad.top + 8, layout.highPt.y - 12)})`}>
              <circle cx="0" cy="12" r="3.4" fill="#f97316" stroke="#ffffff" strokeWidth="1.8" />
              <text x="0" y="0" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#c2410c">
                🔥 High
              </text>
            </g>
          )}
          {layout.showPeakLow && layout.lowPt && (
            <g transform={`translate(${Math.max(pad.left + 32, Math.min(layout.nowX - 48, layout.lowPt.x))}, ${Math.min(pad.top + plotH - 8, layout.lowPt.y + 18)})`}>
              <circle cx="0" cy="-18" r="3.4" fill="#0284c7" stroke="#ffffff" strokeWidth="1.8" />
              <text x="0" y="-2" textAnchor="middle" fontSize="11.5" fontWeight="700" fill="#0369a1">
                🧊 Low
              </text>
            </g>
          )}

          {/* NOW Divider */}
          <line
            x1={layout.nowX}
            x2={layout.nowX}
            y1={pad.top}
            y2={pad.top + plotH}
            stroke={aiColor}
            strokeOpacity="0.45"
            strokeWidth="1.5"
            strokeDasharray="4 4"
          />
          <g transform={`translate(${layout.nowX - 24}, ${pad.top - 22})`}>
            <rect width="48" height="19" rx="9.5" fill={lineColor} />
            <text x="24" y="13" textAnchor="middle" fontSize="10" fontWeight="800" fill="#ffffff">
              NOW
            </text>
          </g>

          {/* Animated AI Cone + Flowing Dashed Target Path */}
          <path d={layout.conePath} fill="url(#heroConeGrad)" />
          <path
            d={layout.medianPath}
            fill="none"
            stroke={aiColor}
            strokeWidth="2.8"
            strokeDasharray="7 5"
            strokeLinecap="round"
            className="dash-flow"
          />

          {/* High / Low Forecast Range Labels */}
          <text
            x={layout.endX - 6}
            y={Math.max(pad.top + 14, layout.hiY - 6)}
            textAnchor="end"
            fontSize="11"
            fontWeight="700"
            fill="#475569"
            className="font-mono-num"
          >
            🎯 High {formatMoney(activeHorizon.highPrice, spec)}
          </text>
          <text
            x={layout.endX - 6}
            y={Math.min(pad.top + plotH - 6, layout.loY + 15)}
            textAnchor="end"
            fontSize="11"
            fontWeight="700"
            fill="#475569"
            className="font-mono-num"
          >
            🛡️ Low {formatMoney(activeHorizon.lowPrice, spec)}
          </text>

          {/* BIG Bold Readable AI Callout Bubble Right on the Chart */}
          <g transform={`translate(${calloutX}, ${calloutY})`}>
            <rect
              width={calloutW}
              height={calloutH}
              rx="12"
              fill={aiColor}
              style={{ filter: "drop-shadow(0 4px 10px rgba(0,0,0,0.14))" }}
            />
            <text x={calloutW / 2} y="18" textAnchor="middle" fontSize="13.5" fontWeight="800" fill="#ffffff">
              {aiEmoji} {activeHorizon.probUpPct}% {aiUp ? "UP" : aiDown ? "DOWN" : "FLAT"}
            </text>
            <text x={calloutW / 2} y="35" textAnchor="middle" fontSize="11.5" fontWeight="600" fill="#f1f5f9" className="font-mono-num">
              {formatMoney(activeHorizon.targetPrice, spec)} ({moveSign}{activeHorizon.movePct.toFixed(2)}%)
            </text>
          </g>

          {/* Target Endpoint Dot */}
          <circle
            cx={layout.endX}
            cy={layout.targetY}
            r="5.5"
            fill={aiColor}
            stroke="#ffffff"
            strokeWidth="2.4"
          />

          {/* Right-Axis Big Live Price Pill */}
          <g transform={`translate(${layout.endX + 5}, ${Math.max(pad.top, Math.min(pad.top + plotH - 24, layout.nowY - 12))})`}>
            <rect
              width="88"
              height="24"
              rx="7"
              fill={priceFlash === "UP" ? "#059669" : priceFlash === "DOWN" ? "#e11d48" : "#111827"}
            />
            <text
              x="44"
              y="16"
              textAnchor="middle"
              fontSize="11"
              fontWeight="800"
              fill="#ffffff"
              className="font-mono-num"
            >
              {formatMoney(layout.lastPrice, spec)}
            </text>
          </g>

          {/* Animated Live Tip with Radar Ripple & Floating Emoji */}
          <g>
            {chart.isMarketLive && (
              <>
                <circle
                  cx={layout.nowX}
                  cy={layout.nowY}
                  r="14"
                  fill={lineColor}
                  fillOpacity="0.18"
                  className="radar-ring"
                />
                <circle
                  cx={layout.nowX}
                  cy={layout.nowY}
                  r="8.5"
                  fill={lineColor}
                  fillOpacity="0.28"
                  className="live-pulse"
                />
              </>
            )}
            <circle
              cx={layout.nowX}
              cy={layout.nowY}
              r="5.2"
              fill={lineColor}
              stroke="#ffffff"
              strokeWidth="2.5"
            />
            <text
              x={layout.nowX}
              y={layout.nowY - 14}
              textAnchor="middle"
              fontSize="13"
              className="float-gentle"
            >
              {liveEmoji}
            </text>
          </g>

          {/* Interactive Hover Crosshair */}
          {hoverInfo && (
            <g>
              <line
                x1={hoverInfo.x}
                x2={hoverInfo.x}
                y1={pad.top}
                y2={pad.top + plotH}
                stroke="#64748b"
                strokeOpacity="0.45"
                strokeDasharray="3 3"
              />
              <circle
                cx={hoverInfo.x}
                cy={hoverInfo.y}
                r="5.2"
                fill={
                  hoverInfo.mode === "MARKER"
                    ? hoverInfo.correct
                      ? "#10b981"
                      : "#f43f5e"
                    : hoverInfo.mode === "AI"
                      ? aiColor
                      : lineColor
                }
                stroke="#ffffff"
                strokeWidth="2.2"
              />
            </g>
          )}

          {/* Axis Time Labels */}
          <text x={pad.left} y={height - 10} fontSize="11" fontWeight="600" fill="#94a3b8">
            {range === "1d" ? "Live Today" : `${range.toUpperCase()} History`}
          </text>
          <text x={layout.nowX} y={height - 10} textAnchor="middle" fontSize="11" fontWeight="700" fill={lineColor}>
            Right Now
          </text>
          <text x={layout.endX} y={height - 10} textAnchor="end" fontSize="11" fontWeight="700" fill={aiColor}>
            +{activeHorizon.label}
          </text>
        </svg>
      </div>
    </div>
  );
}
