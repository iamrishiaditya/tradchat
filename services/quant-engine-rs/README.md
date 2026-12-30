# High-Scale Rust Quant Service Blueprint (Axum + Tokio)

When TradePulse grows past serverless free-tier latency/concurrency limits,
move the compute-heavy live tick ingestion + Monte Carlo pipeline from
`src/lib/quant/` into a dedicated Rust service here **without changing a single
line of the UI**:

1. Set `QUANT_ENGINE_RUST_URL=https://quant.yourdomain.com` and
   `QUANT_ENGINE_SHARED_SECRET=<strong-random-hex>` in `.env`.
2. Implement the exact same JSON contract under `/api/v1/rooms/:symbol`:
   - `GET /health`
   - `GET /v1/rooms`
   - `GET /v1/rooms/:symbol/snapshot`
3. Port the pure functions from `src/lib/quant/{kalman,garch,regime,signals,forecast,calibration}.ts`
   using `nalgebra` + `rand_distr` + `rustfft` over Tokio WebSockets.

Notice `src/lib/core/types.ts` already defines the stable wire contract and
`okJson(...)` reports `meta.engine: "RUST_AXUM"` automatically once enabled.
