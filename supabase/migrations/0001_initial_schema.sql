-- =============================================================================
-- TradePulse PostgreSQL Schema v2 (Supabase Forever-Free Tier Ready)
-- Strict Row Level Security (RLS) is ENABLED on ALL tables.
-- Server API handlers access via SUPABASE_SERVICE_ROLE_KEY only.
-- Paste this entire file into Supabase Dashboard -> SQL Editor -> Run.
-- =============================================================================

create extension if not exists "pgcrypto";

-- 1. User profiles (supports local scrypt auth now + Supabase Auth link)
create table if not exists public.profiles (
  id text primary key,
  email text not null unique,
  password_hash text not null,
  handle text not null unique check (char_length(handle) between 2 and 24),
  country text not null default 'IN' check (char_length(country) between 2 and 4),
  plan text not null default 'FREE' check (plan in ('FREE', 'PRO', 'DESK')),
  paper_balance numeric(14, 2) not null default 25000.00 check (paper_balance >= 0),
  watchlist text[] not null default array['BTC-USD', 'RELIANCE.NS', 'AAPL'],
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2. Dynamic global rooms catalog (auto-upserted whenever any worldwide ticker is opened)
create table if not exists public.rooms (
  symbol text primary key check (char_length(symbol) between 1 and 24),
  display_symbol text not null,
  name text not null,
  region text not null default 'US' check (region in ('US', 'IN', 'EU', 'JP', 'UK', 'CRYPTO')),
  exchange text not null default 'GLOBAL',
  currency text not null default 'USD',
  sector text not null default 'Global Market',
  is_active boolean not null default true,
  created_at timestamptz not null default now()
);

-- 3. Real-time group chat messages (v2: reply-to quotes, edits, pins, price snapshots, per-user reactions)
create table if not exists public.chat_messages (
  id text primary key,
  room_symbol text not null,
  author_type text not null check (author_type in ('USER', 'AI', 'SYSTEM')),
  author_id text not null,
  author_name text not null check (char_length(author_name) between 2 and 32),
  author_badge text,
  author_country text,
  stance text check (stance in ('BULL', 'BEAR', 'WATCH')),
  body text not null check (char_length(body) between 1 and 600),
  reply_to jsonb,
  price_snapshot numeric(18, 6),
  pinned boolean not null default false,
  edited_at timestamptz,
  ai_meta jsonb,
  reactions jsonb not null default '[]'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists idx_chat_messages_room_time
  on public.chat_messages (room_symbol, created_at desc);

create index if not exists idx_chat_messages_pinned
  on public.chat_messages (room_symbol) where pinned = true;

-- 4. Community sentiment votes (1 real vote per actor per room)
create table if not exists public.sentiment_votes (
  room_symbol text not null,
  voter_key text not null,
  stance text not null check (stance in ('BULL', 'BEAR', 'WATCH')),
  updated_at timestamptz not null default now(),
  primary key (room_symbol, voter_key)
);

-- 5. Quant forecast calibration ledger (optional historical tracking)
create table if not exists public.forecast_calibration (
  id bigserial primary key,
  room_symbol text not null,
  horizon text not null check (horizon in ('5s', '15s', '60s', '5m', '1h', '1d', '7d')),
  entry_price numeric(18, 6) not null,
  predicted_p50 numeric(18, 6) not null,
  p10 numeric(18, 6) not null,
  p90 numeric(18, 6) not null,
  prob_up numeric(5, 4) not null check (prob_up between 0 and 1),
  realized_price numeric(18, 6),
  brier_score numeric(6, 5),
  graded_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists idx_calibration_room_horizon
  on public.forecast_calibration (room_symbol, horizon, created_at desc);

-- 6. Payment orders (Stripe & Razorpay verified server-side via HMAC/webhooks)
create table if not exists public.payment_orders (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  provider text not null check (provider in ('STRIPE', 'RAZORPAY')),
  plan text not null check (plan in ('PRO', 'DESK')),
  amount integer not null check (amount > 0),
  currency text not null check (currency in ('USD', 'INR')),
  status text not null default 'CREATED' check (status in ('CREATED', 'PAID', 'FAILED')),
  provider_order_id text not null unique,
  provider_payment_id text,
  test_mode boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 7. AES-256-GCM encrypted user secrets vault (never readable by anon/auth clients)
create table if not exists public.user_secrets (
  id text primary key,
  user_id text not null references public.profiles(id) on delete cascade,
  label text not null check (char_length(label) between 2 and 40),
  encrypted_value text not null,
  masked_hint text not null,
  created_at timestamptz not null default now(),
  unique (user_id, label)
);

-- 8. Free-Tier Storage Guard helper: keep latest 250 messages per room so DB stays < 100 MB forever
create or replace function public.prune_old_chat_messages(keep_per_room integer default 250)
returns integer
language plpgsql
security definer
as $$
declare
  deleted_count integer := 0;
begin
  with ranked as (
    select id,
           row_number() over (partition by room_symbol order by pinned desc, created_at desc) as rn
    from public.chat_messages
  )
  delete from public.chat_messages
  where id in (select id from ranked where rn > keep_per_room);

  get diagnostics deleted_count = row_count;
  return deleted_count;
end;
$$;

-- =============================================================================
-- STRICT ROW LEVEL SECURITY (RLS) ON EVERY SINGLE TABLE
-- Default DENY for anon & authenticated clients.
-- Server routes use SUPABASE_SERVICE_ROLE_KEY which operates server-side only.
-- =============================================================================

alter table public.profiles enable row level security;
alter table public.rooms enable row level security;
alter table public.chat_messages enable row level security;
alter table public.sentiment_votes enable row level security;
alter table public.forecast_calibration enable row level security;
alter table public.payment_orders enable row level security;
alter table public.user_secrets enable row level security;

-- Drop old policies cleanly on re-run
drop policy if exists "rooms_public_read" on public.rooms;
drop policy if exists "chat_messages_public_read" on public.chat_messages;
drop policy if exists "calibration_public_read" on public.forecast_calibration;
drop policy if exists "profiles_own_read" on public.profiles;
drop policy if exists "orders_own_read" on public.payment_orders;

-- Public read-only policies for non-sensitive room catalog & public chat messages
create policy "rooms_public_read" on public.rooms
  for select using (is_active = true);

create policy "chat_messages_public_read" on public.chat_messages
  for select using (true);

create policy "calibration_public_read" on public.forecast_calibration
  for select using (true);

-- profiles (contains password_hash), sentiment_votes, payment_orders, and user_secrets
-- intentionally have NO direct browser policies -> strictly server service_role only!

-- Enable Supabase Realtime broadcast for chat_messages (safe read-only live updates)
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    begin
      alter publication supabase_realtime add table public.chat_messages;
    exception when duplicate_object then
      null;
    end;
  end if;
end $$;

-- =============================================================================
-- EXPLICIT ROLE GRANTS (Required for newer least-privilege Supabase projects)
-- Server uses service_role only; private tables stay completely denied to anon/auth.
-- =============================================================================

grant usage on schema public to service_role;
grant all privileges on table public.profiles to service_role;
grant all privileges on table public.rooms to service_role;
grant all privileges on table public.chat_messages to service_role;
grant all privileges on table public.sentiment_votes to service_role;
grant all privileges on table public.forecast_calibration to service_role;
grant all privileges on table public.payment_orders to service_role;
grant all privileges on table public.user_secrets to service_role;
grant usage, select on all sequences in schema public to service_role;
grant execute on function public.prune_old_chat_messages(integer) to service_role;

-- Public read-only tables only (writes remain strictly server service_role only)
grant usage on schema public to anon, authenticated;
grant select on table public.rooms, public.chat_messages, public.forecast_calibration to anon, authenticated;
revoke all on table public.profiles, public.sentiment_votes, public.payment_orders, public.user_secrets from anon, authenticated;
