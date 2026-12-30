"use client";

import type { HorizonKey, InstrumentSpec, QuantSnapshot } from "@/lib/core/types";
import { formatMoney } from "@/lib/market/instruments";

interface DeepMathLabProps {
  spec: InstrumentSpec;
  snapshot: QuantSnapshot;
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b border-gray-100 py-2 text-xs last:border-b-0">
      <span className="text-[var(--ink-secondary)]">{label}</span>
      <span className="font-mono-num font-medium text-[var(--ink-primary)]">{value}</span>
    </div>
  );
}

export function DeepMathLab({ spec, snapshot }: DeepMathLabProps) {
  const { kalman, garch, ou, hurst, markov, fft, indicators, risk, calibration } = snapshot;

  return (
    <div className="space-y-4">
      <p className="text-xs text-[var(--ink-muted)]">
        Optional quantitative calculations computed directly on {spec.displaySymbol}&apos;s price series.
        Probabilities measure historical patterns — markets remain uncertain.
      </p>

      <div className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-2xl border border-[var(--border-subtle)] bg-white p-4">
          <h4 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
            Trend Filter (Kalman)
          </h4>
          <Row label="Smoothed Price" value={formatMoney(kalman.denoisedPrice, spec)} />
          <Row
            label="Estimated Drift"
            value={`${kalman.driftBpsPerMin >= 0 ? "+" : ""}${kalman.driftBpsPerMin.toFixed(2)} bps/min`}
          />
          <Row label="Trend t-Stat" value={kalman.trendTStat.toFixed(2)} />
          <Row label="Filter Gain" value={kalman.kalmanGain.toFixed(3)} />
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-white p-4">
          <h4 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
            Volatility (GARCH 1,1)
          </h4>
          <Row label="Annualized Vol" value={`${garch.annualizedVolPct.toFixed(1)}%`} />
          <Row label="EWMA Vol (λ=0.94)" value={`${garch.ewmaAnnualizedVolPct.toFixed(1)}%`} />
          <Row label="α / β" value={`${garch.alpha.toFixed(3)} / ${garch.beta.toFixed(3)}`} />
          <Row label="Regime / Jump Ratio" value={`${garch.regime} (${garch.jumpRatio.toFixed(2)})`} />
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-white p-4">
          <h4 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
            Mean Reversion &amp; Persistence
          </h4>
          <Row label="OU Equilibrium" value={formatMoney(ou.equilibriumPrice, spec)} />
          <Row label="Half-life" value={ou.halfLifeSec ? `${ou.halfLifeSec.toFixed(1)}s` : "Trending"} />
          <Row label="Hurst Exponent" value={`${hurst.hurst.toFixed(2)} (${hurst.interpretation.toLowerCase().replace("_", " ")})`} />
          <Row label="Cycle Period (FFT)" value={fft.dominantPeriodSec ? `~${fft.dominantPeriodSec}s` : "None strong"} />
        </div>

        <div className="rounded-2xl border border-[var(--border-subtle)] bg-white p-4">
          <h4 className="mb-2 text-xs font-semibold text-[var(--ink-primary)]">
            Risk &amp; Market Mood
          </h4>
          <Row
            label="Bull / Range / Bear (HMM)"
            value={`${Math.round(markov.bullProb * 100)}% / ${Math.round(markov.rangeProb * 100)}% / ${Math.round(markov.bearProb * 100)}%`}
          />
          <Row label="RSI (14)" value={indicators.rsi14.toFixed(1)} />
          <Row
            label="VaR / CVaR (95%, 1m)"
            value={`-${risk.var95Bps1m.toFixed(1)} / -${risk.cvar95Bps1m.toFixed(1)} bps`}
          />
          <Row
            label="Quarter-Kelly Cap"
            value={`${(risk.quarterKellyFraction * 100).toFixed(1)}%`}
          />
        </div>
      </div>

      <div className="rounded-2xl border border-[var(--border-subtle)] bg-white p-4">
        <div className="mb-2 flex items-center justify-between gap-2">
          <h4 className="text-xs font-semibold text-[var(--ink-primary)]">
            Model Accuracy Tracker
          </h4>
          <span className="font-mono-num text-[11px] text-[var(--ink-muted)]">
            {calibration.totalGraded} graded · Hit {calibration.overallHitRatePct}% · Brier {calibration.overallBrierScore}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-gray-100 text-[11px] text-[var(--ink-muted)]">
                <th className="py-1.5 pr-3 font-medium">Horizon</th>
                <th className="py-1.5 pr-3 font-medium">Samples</th>
                <th className="py-1.5 pr-3 font-medium">Hit Rate</th>
                <th className="py-1.5 pr-3 font-medium">Brier</th>
                <th className="py-1.5 font-medium">P10–P90 Cover</th>
              </tr>
            </thead>
            <tbody className="font-mono-num">
              {(["5s", "15s", "60s", "5m"] as HorizonKey[]).map((k) => {
                const row = calibration.horizons[k];
                return (
                  <tr key={k} className="border-b border-gray-50 last:border-b-0">
                    <td className="py-1.5 pr-3 font-medium">{k}</td>
                    <td className="py-1.5 pr-3 text-[var(--ink-secondary)]">{row.sampleCount}</td>
                    <td className="py-1.5 pr-3">{row.hitRatePct}%</td>
                    <td className="py-1.5 pr-3 text-[var(--ink-secondary)]">{row.brierScore.toFixed(3)}</td>
                    <td className="py-1.5 text-[var(--ink-secondary)]">{row.coneCoveragePct}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
