# TradChat — Global Stock Chat & Live AI Analysis

Live at **https://tradchat.online** (and https://www.tradchat.online).

TradChat is a consumer-grade, cross-platform trading community where anyone can search any stock or crypto worldwide (**US, India/NSE/BSE, Europe, Japan, Korea, UK, and 24/7 Crypto**), watch real-time animated charts with multi-factor AI analysis & breaking news, and chat live with traders.

> **Honesty & Risk Disclaimer:** TradePulse provides probabilistic analytics, simulated/live market feeds (clearly badged `SIM FEED` vs `LIVE FEED`), and community discussion for education and research. It is **not** licensed financial advice and never guarantees profits. Markets carry risk of loss.

---

## Architecture (One Codebase → Web, Desktop & Mobile)

- **Shared UI**: Next.js 15 (App Router) + React 19 + TypeScript (strict) + Tailwind CSS + Framer Motion + Lucide icons.
- **Cross-Platform Shells**: Tauri v2 (`src-tauri/`) wraps the exact same UI into lightweight native apps for **Windows (`.exe`/`.msi`), macOS (`.dmg`), Linux (`.AppImage`/`.deb`), Android (`.aab`/`.apk`), and iOS**. Platform APIs are isolated behind `src/lib/platform/`.
- **Versioned API Contract**: Modular REST/JSON routes under `/api/v1/*` with `zod` input validation, length caps, per-IP/per-user rate limiting, `httpOnly`/`sameSite` cookies, `scrypt` + `timingSafeEqual` password hashing, and AES-256-GCM encrypted user secrets.
- **High-Scale Swap Ready**: Quant math is isolated in pure TypeScript modules under `src/lib/quant/` matching the wire contract documented in `services/quant-engine-rs/README.md` for future migration to Rust (Axum + Tokio).
- **Forever Free-Tier Integrations (All Cleanly Gated Behind `.env`)**:
  - **Database & Auth**: Local atomic JSON store out of the box → swap to **Supabase PostgreSQL + Auth** using `supabase/migrations/0001_initial_schema.sql` (strict **RLS enabled on ALL tables**).
  - **Rate Limiting**: In-memory sliding window fallback → **Upstash Redis REST API**.
  - **Media Storage**: Local fallback → **Cloudflare R2** (S3-compatible, zero egress).
  - **Payments**: **Stripe** (global USD) + **Razorpay** (India/UPI INR) verified server-side via constant-time HMAC signatures & webhooks.
  - **Market Feed**: Calibrated Merton-Heston jump-diffusion simulator (`SIM FEED`) → optional `FINNHUB_API_KEY` (`LIVE FEED`).
  - **AI Co-Pilot**: Instant local deterministic Quant-AI responder → optional `GEMINI_API_KEY` phrasing enrichment (always grounded in live math outputs).

---

## Quantitative Math Engine (`src/lib/quant/`)

Every number shown in Simple View, Group Chat `@AI` replies, and **Deep Math Lab** is genuinely computed per snapshot in real time:

1. **Local Linear Trend Kalman Filter** (`kalman.ts`) — log-price state-space denoising with adaptive MAD measurement variance and symmetric positive-definite **Joseph covariance updates**.
2. **GARCH(1,1) Conditional Volatility** (`garch.ts`) — variance-targeted constrained MLE ($\sigma_t^2 = \omega + \alpha \epsilon_{t-1}^2 + \beta \sigma_{t-1}^2$), RiskMetrics EWMA ($\lambda = 0.94$), and Bipower Variation jump detection.
3. **Ornstein-Uhlenbeck MLE** (`regime.ts`) — exact discrete AR(1) mapping estimating mean-reversion speed $\theta$, equilibrium $\mu$, half-life $t_{1/2} = \ln 2 / \theta$, and deviation z-score.
4. **Hurst Exponent** (`regime.ts`) — blended multi-scale R/S analysis and Lo-MacKinlay Variance Ratio (`VR(4)`, `VR(8)`).
5. **3-State Bayesian Hidden Markov Regime Filter** (`regime.ts`) — log-sum-exp forward filter across Bull Drift / Sideways / Bear Drift regimes with Shannon entropy.
6. **Radix-2 Cooley-Tukey FFT** (`signals.ts`) — Hann-windowed power spectral density for dominant cycle period detection, plus Wilder RSI(14), MACD(12,26,9), Bollinger %B, VWAP, ATR, and tick-rule Order-Flow Imbalance (OFI).
7. **Antithetic-Variate Student-$t$ ($\nu=5$) Monte Carlo Cone** (`forecast.ts`) — 512 fat-tail paths across **5s, 15s, 60s, and 5m** horizons producing `P10 / P25 / P50 / P75 / P90` fan bands, VaR/CVaR (95%, 99%), Sharpe/Sortino proxies, and strictly capped Quarter-Kelly position sizing.
8. **Live Self-Calibration Ledger** (`calibration.ts`) — grades past predictions against realized prices, displaying **Hit Rate**, **Brier Score**, **MAE (bps)**, and **P10–P90 cone coverage**.

---

## Local Development (Zero Setup Required)

```bash
npm install
cp .env.example .env.local   # optional — works without any keys locally
npm run dev
```

Open http://localhost:3000.

## Verification Commands

```bash
npm test              # Runs quant engine unit tests (tsx + node:test)
npm run typecheck     # Strict TypeScript check
npm run lint          # ESLint check
npm run build         # Production Next.js build
```

## Connecting Supabase Later

1. Create a free Supabase project.
2. Run `supabase/migrations/0001_initial_schema.sql` in the SQL Editor (creates all 8 tables with strict RLS enabled).
3. Add `SUPABASE_URL`, `SUPABASE_ANON_KEY`, and `SUPABASE_SERVICE_ROLE_KEY` to `.env.local`.

## Packaging Native Apps with Tauri v2

Once Rust (`rustup`) and the Tauri CLI (`@tauri-apps/cli`) are installed on your machine:

```bash
npm install -D @tauri-apps/cli
# Desktop: Windows (.exe/.msi), macOS (.dmg), Linux (.AppImage/.deb)
npx tauri build

# Mobile: Android (.aab/.apk) & iOS (on macOS/Xcode)
npx tauri android init && npx tauri android build
npx tauri ios init && npx tauri ios build
```

> Note: Set `NEXT_PUBLIC_API_BASE_URL=https://your-deployed-api.com` before running `tauri build` because static native bundles call your remote `/api/v1/*` backend over HTTPS.
