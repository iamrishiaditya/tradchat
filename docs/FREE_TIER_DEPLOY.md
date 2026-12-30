# TradePulse Forever-Free Cloudflare Architecture Guide

Everything runs on **Cloudflare Free** + **Supabase Free** + **Upstash Redis Free** + **Gemini Free** (**\$0/month, zero Vercel, zero phone number required**).

## Free-Tier Limits (Honest Numbers)

| Layer | Service | Forever-Free Allowance |
| --- | --- | --- |
| **App + API + Edge CDN + DNS + SSL + DDoS** | Cloudflare Workers + Free DNS | 100,000 Worker req/day, **unlimited static bandwidth & CDN cache hits**, free SSL & WAF |
| **Database + Auth** | Supabase Free | 500 MB Postgres, 50,000 MAU, RLS enabled on ALL tables |
| **Rate Limit** | Upstash Redis Free | 500,000 commands/mo (REST API, zero connection pools) |
| **AI Chat Summary** | Gemini (`gemini-2.5-flash-lite`) | Free tier quota (falls back smoothly to local Quant-AI if throttled) |
| **Media Storage (optional later)** | Cloudflare R2 Free | 10 GB storage, **\$0 egress fees** |
| **Live Market & News** | Binance Spot/L2 + Yahoo + Google News RSS | \$0, zero API keys required |

## Step 1 — Run the SQL Grants in Supabase (10 Seconds)

If your tables are already created and `service_role` gets HTTP 403 (`permission denied`), paste this into **Supabase Dashboard → SQL Editor → Run**:

```sql
grant usage on schema public to service_role;
grant all privileges on table public.profiles, public.rooms, public.chat_messages, public.sentiment_votes, public.forecast_calibration, public.payment_orders, public.user_secrets to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.prune_old_chat_messages(integer) to service_role;
grant usage on schema public to anon, authenticated;
grant select on table public.rooms, public.chat_messages, public.forecast_calibration to anon, authenticated;
revoke all on table public.profiles, public.sentiment_votes, public.payment_orders, public.user_secrets from anon, authenticated;
```

*(Already included at the bottom of `supabase/migrations/0001_initial_schema.sql` for fresh setups.)*

## Step 2 — Deploy to Cloudflare Workers (Zero Vercel!)

1. Sign in once from terminal:
   ```bash
   npx wrangler login
   ```
2. Push your production secrets securely into Cloudflare (**never commit `.env.local`**):
   ```bash
   npx wrangler secret put SUPABASE_URL
   npx wrangler secret put SUPABASE_ANON_KEY
   npx wrangler secret put SUPABASE_SERVICE_ROLE_KEY
   npx wrangler secret put UPSTASH_REDIS_REST_URL
   npx wrangler secret put UPSTASH_REDIS_REST_TOKEN
   npx wrangler secret put GEMINI_API_KEY
   npx wrangler secret put SESSION_SECRET
   npx wrangler secret put ENCRYPTION_MASTER_KEY
   npx wrangler secret put CRON_SECRET
   ```
3. Build & deploy on Cloudflare Workers:
   ```bash
   npm run cf:deploy
   ```
   Cloudflare gives you an instant HTTPS URL (`https://tradepulse.<your-subdomain>.workers.dev`).

## Step 3 — Connect Your Custom Domain (When Ready)

1. In **Cloudflare Dashboard → Add a Site**, add your purchased domain and update nameservers at your registrar.
2. In **Workers & Pages → tradepulse → Settings → Domains & Routes**, click **Add Custom Domain** (`yourdomain.com` and `www.yourdomain.com`).
3. Update `NEXT_PUBLIC_APP_URL` in `wrangler.jsonc` to `https://yourdomain.com` and re-run `npm run cf:deploy`.

## Step 4 — Keep Supabase Free Forever (No 7-Day Pause)

Schedule a daily free ping (e.g., GitHub Actions cron or cron-job.org) to:
- `GET https://yourdomain.com/api/v1/cron/keepalive`
- Header: `Authorization: Bearer <YOUR_CRON_SECRET>`

It checks DB reachability AND runs `prune_old_chat_messages(250)` to keep Postgres comfortably below 500 MB forever!
