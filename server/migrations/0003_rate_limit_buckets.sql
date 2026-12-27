-- Shared rate-limit buckets (Architecture V2 Phase 11 / Phase 6 durable state).
-- Optional Postgres backend for multi-instance rate limiting selected with
-- RATE_LIMIT_BACKEND=postgres. Rows expire at reset_at and are pruned by the
-- retention sweep.

create table if not exists rate_limit_buckets (
  key text primary key,
  count integer not null,
  window_starts_at timestamptz not null default now(),
  reset_at timestamptz not null,
  updated_at timestamptz not null default now()
);

create index if not exists rate_limit_buckets_reset_idx
  on rate_limit_buckets (reset_at);
