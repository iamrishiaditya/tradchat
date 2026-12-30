export type MarketRegion = "US" | "IN" | "EU" | "JP" | "UK" | "CRYPTO";

export type DataSourceMode = "SIMULATED" | "LIVE";

export type SignalVerdict =
  | "STRONG_BULL"
  | "LEAN_BULL"
  | "NEUTRAL"
  | "LEAN_BEAR"
  | "STRONG_BEAR"
  | "VOLATILITY_CAUTION";

export type VolatilityRegime = "CALM" | "NORMAL" | "ELEVATED" | "STORM";

export type MarketRegimeLabel = "BULL_TREND" | "MEAN_REVERTING" | "SIDEWAYS" | "BEAR_TREND";

export interface InstrumentSpec {
  symbol: string;
  displaySymbol: string;
  name: string;
  region: MarketRegion;
  exchange: string;
  countryCode: string;
  currency: string;
  currencySymbol: string;
  sector: string;
  basePrice: number;
  annualVol: number; // e.g. 0.34 = 34%
  tickSize: number;
  decimals: number;
  avgVolumePerSec: number;
  driftAnnual: number; // slight prior drift for simulation realism
  baseOnlineTraders: number;
  description: string;
}

export interface MarketTick {
  ts: number; // epoch ms
  price: number;
  volume: number;
  side: 1 | -1 | 0; // tick-rule initiator side (+1 buy, -1 sell)
  bid: number;
  ask: number;
}

export interface KalmanState {
  denoisedPrice: number;
  denoisedSeries: number[];
  driftPerSec: number; // log-return per second
  driftBpsPerMin: number;
  accelerationPerSec2: number;
  innovationZScore: number;
  kalmanGain: number;
  logPriceStd: number;
  trendTStat: number;
}

export interface GarchResult {
  omega: number;
  alpha: number;
  beta: number;
  persistence: number; // alpha + beta
  sigmaPerTick: number;
  sigmaPerSec: number;
  annualizedVolPct: number;
  ewmaAnnualizedVolPct: number;
  realizedVolBps1m: number;
  jumpRatio: number; // RV / BV proxy (> 1.4 implies jump activity)
  regime: VolatilityRegime;
  longRunVolPct: number;
  logLikelihood: number;
}

export interface OuResult {
  theta: number; // mean reversion speed (1/sec)
  equilibriumPrice: number;
  halfLifeSec: number | null;
  deviationZScore: number;
  pullPerSec: number; // expected OU log-return pull/sec
  isStationary: boolean;
}

export interface HurstResult {
  hurst: number; // 0..1 (<0.45 mean revert, ~0.5 random walk, >0.55 trend)
  rsHurst: number;
  varianceRatioQ4: number;
  varianceRatioQ8: number;
  interpretation: "MEAN_REVERTING" | "RANDOM_WALK" | "TRENDING";
}

export interface MarkovRegime {
  bullProb: number;
  rangeProb: number;
  bearProb: number;
  dominant: "BULL" | "RANGE" | "BEAR";
  expectedDriftPerSec: number;
  entropy: number; // normalized 0..1 (1 = totally uncertain)
}

export interface FftSpectrumBin {
  periodSec: number;
  power: number; // normalized 0..1
}

export interface FftResult {
  dominantPeriodSec: number | null;
  spectralClarity: number; // 0..1 (1 = strong pure cycle)
  bins: FftSpectrumBin[];
}

export interface IndicatorSuite {
  rsi14: number;
  macd: number;
  macdSignal: number;
  macdHist: number;
  macdHistSlope: number;
  bollingerPctB: number;
  bollingerBandwidthPct: number;
  vwap: number;
  vwapDeviationPct: number;
  atrBps: number;
  orderFlowImbalance: number; // -1..+1
  volumeSurgeZ: number;
}

export interface RiskMetrics {
  var95Bps1m: number;
  var99Bps1m: number;
  cvar95Bps1m: number;
  cvar99Bps1m: number;
  sharpeProxy: number;
  sortinoProxy: number;
  maxDrawdownPct: number;
  fullKellyFraction: number;
  quarterKellyFraction: number; // capped safely at 0.15
  suggestedStopBps: number;
  suggestedTargetBps: number;
  riskRewardRatio: number;
}

export type HorizonKey = "5s" | "15s" | "60s" | "5m";

export interface ForecastConePoint {
  offsetSec: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
}

export interface HorizonForecast {
  key: HorizonKey;
  label: string;
  seconds: number;
  expectedPrice: number;
  expectedReturnPct: number;
  expectedReturnBps: number;
  p10: number;
  p25: number;
  p50: number;
  p75: number;
  p90: number;
  probUp: number; // 0..1
  probFlat: number; // 0..1
  probDown: number; // 0..1
  signalEdgePct: number; // probUp - probDown in %
}

export interface CalibrationHorizonStats {
  key: HorizonKey;
  sampleCount: number;
  hitRatePct: number; // directional accuracy
  brierScore: number; // lower is better (0.25 = coin flip)
  maeBps: number;
  coneCoveragePct: number; // % of realized prices landing inside P10..P90 (target ~80%)
}

export interface CalibrationStats {
  overallHitRatePct: number;
  overallBrierScore: number;
  totalGraded: number;
  horizons: Record<HorizonKey, CalibrationHorizonStats>;
  reliabilityNote: string;
}

export interface PlainEnglishInsight {
  verdict: SignalVerdict;
  verdictLabel: string;
  shortAction: string;
  confidencePct: number; // honest 0..95 calibrated confidence
  edgeScore: number; // -100..+100
  headline: string;
  summary: string;
  reasons: string[];
  riskWarning: string;
  invalidationText: string;
  simpleMeters: {
    momentum: { label: string; value: number; tone: "bull" | "bear" | "neutral" };
    trend: { label: string; value: number; tone: "bull" | "bear" | "neutral" };
    buyers: { label: string; value: number; tone: "bull" | "bear" | "neutral" };
    calmness: { label: string; value: number; tone: "bull" | "bear" | "neutral" };
  };
}

export interface QuantSnapshot {
  symbol: string;
  ts: number;
  source: DataSourceMode;
  price: number;
  prevPrice: number;
  sessionOpen: number;
  change: number;
  changePct: number;
  high: number;
  low: number;
  spreadBps: number;
  tickIntervalSec: number;
  ticks: MarketTick[];
  kalman: KalmanState;
  garch: GarchResult;
  ou: OuResult;
  hurst: HurstResult;
  markov: MarkovRegime;
  fft: FftResult;
  indicators: IndicatorSuite;
  risk: RiskMetrics;
  forecasts: Record<HorizonKey, HorizonForecast>;
  cone: ForecastConePoint[];
  calibration: CalibrationStats;
  insight: PlainEnglishInsight;
  regimeLabel: MarketRegimeLabel;
  computeMs: number;
}

export interface RoomSummary {
  spec: InstrumentSpec;
  price: number;
  changePct: number;
  verdict: SignalVerdict;
  confidencePct: number;
  onlineTraders: number;
  sparkline: number[];
  source: DataSourceMode;
  expected60sBps: number;
  probUp60s: number;
}

export type ChatAuthorType = "USER" | "AI" | "COMMUNITY_BOT" | "SYSTEM";
export type ChatStance = "BULL" | "BEAR" | "WATCH" | null;

export interface ChatReaction {
  emoji: string;
  count: number;
  reactedByMe?: boolean;
  userIds?: string[]; // real per-actor tracking so toggles never duplicate
}

export interface ChatReplyPreview {
  id: string;
  authorName: string;
  text: string;
}

export interface ChatMessage {
  id: string;
  symbol: string;
  authorType: ChatAuthorType;
  authorId: string;
  authorName: string;
  authorBadge?: string;
  authorCountry?: string;
  stance: ChatStance;
  text: string;
  createdAt: number;
  editedAt?: number;
  pinned?: boolean;
  replyTo?: ChatReplyPreview;
  priceSnapshot?: number; // real live price when message was sent
  reactions: ChatReaction[];
  aiMeta?: {
    verdict: SignalVerdict;
    confidencePct: number;
    target5s?: number;
    target15s?: number;
    target60s?: number;
    probUp60s?: number;
    bullets?: string[];
  };
}

export type PublicRealtimeConfig =
  | {
      provider: "SUPABASE_REALTIME";
      supabaseUrl: string;
      supabaseAnonKey: string;
    }
  | {
      provider: "SSE";
    };

export interface SentimentVoteSummary {
  symbol: string;
  bullCount: number;
  bearCount: number;
  watchCount: number;
  myVote: ChatStance;
}

export interface UserProfile {
  id: string;
  email: string;
  handle: string;
  country: string;
  plan: "FREE" | "PRO" | "DESK";
  paperBalance: number;
  watchlist: string[];
  createdAt: number;
}

export interface PaperPosition {
  id: string;
  symbol: string;
  side: "LONG" | "SHORT";
  entryPrice: number;
  quantity: number;
  notionalUsd: number;
  stopPrice: number;
  targetPrice: number;
  openedAt: number;
  status: "OPEN" | "CLOSED";
  exitPrice?: number;
  closedAt?: number;
  realizedPnl?: number;
  aiVerdictAtEntry: SignalVerdict;
}

export interface PaymentOrder {
  id: string;
  userId: string;
  provider: "STRIPE" | "RAZORPAY";
  plan: "PRO" | "DESK";
  amount: number; // smallest currency unit (cents or paise)
  currency: "USD" | "INR";
  status: "CREATED" | "PAID" | "FAILED";
  providerOrderId: string;
  providerPaymentId?: string;
  createdAt: number;
  updatedAt: number;
  testMode: boolean;
}

export interface ApiSuccess<T> {
  ok: true;
  data: T;
  meta?: {
    source?: DataSourceMode;
    ts: number;
    engine: "LOCAL_TS" | "RUST_AXUM";
  };
}

export interface ApiError {
  ok: false;
  error: {
    code: string;
    message: string;
    details?: unknown;
  };
}

export type ApiResponse<T> = ApiSuccess<T> | ApiError;
