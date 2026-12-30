import type { InstrumentSpec, QuantSnapshot } from "../core/types";
import { generateLocalAiChatReply } from "../quant/analyst";
import { roundTo } from "../quant/math-utils";

/**
 * Produces a grounded @AI reply inside a stock group chat room.
 * - Uses optional Gemini API (`GEMINI_API_KEY`) when configured for rich phrasing.
 * - Always grounds every number in the live mathematical QuantSnapshot.
 * - Falls back instantaneously to the deterministic local Quant-AI engine.
 */
export async function generateRoomAiReply(
  userPrompt: string,
  spec: InstrumentSpec,
  snap: QuantSnapshot
): Promise<{ text: string; bullets: string[] }> {
  const local = generateLocalAiChatReply(userPrompt, spec, snap);
  const geminiKey = process.env.GEMINI_API_KEY?.trim();
  if (!geminiKey) return local;

  try {
    const systemContext = [
      `You are TradChat AI inside the ${spec.displaySymbol} (${spec.exchange}) live trader group chat.`,
      `Keep replies under 3 short, friendly, plain-English sentences. Never promise profits or give licensed financial advice.`,
      `Live grounded facts: price=${spec.currencySymbol}${snap.price.toFixed(spec.decimals)}, verdict=${snap.insight.verdictLabel} (${snap.insight.confidencePct}%),`,
      `next 5s median=${snap.forecasts["5s"].p50.toFixed(spec.decimals)}, next 60s median=${snap.forecasts["60s"].p50.toFixed(spec.decimals)} (probUp=${Math.round(snap.forecasts["60s"].probUp * 100)}%),`,
      `GARCH vol=${roundTo(snap.garch.annualizedVolPct, 1)}% (${snap.garch.regime}), Hurst=${roundTo(snap.hurst.hurst, 2)}, OFI=${roundTo(snap.indicators.orderFlowImbalance, 2)}, hitRate=${snap.calibration.overallHitRatePct}%.`,
    ].join(" ");

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3500);
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${encodeURIComponent(geminiKey)}`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          contents: [
            { role: "user", parts: [{ text: `${systemContext}\n\nTrader asks: ${userPrompt.slice(0, 320)}` }] },
          ],
          generationConfig: { maxOutputTokens: 180, temperature: 0.35 },
        }),
        signal: controller.signal,
      }
    );
    clearTimeout(timeout);
    if (!res.ok) return local;

    const json = (await res.json()) as {
      candidates?: { content?: { parts?: { text?: string }[] } }[];
    };
    const reply = json.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!reply) return local;
    return { text: reply, bullets: local.bullets.slice(0, 3) };
  } catch {
    return local;
  }
}
