-- Durable execution records (Architecture V2 Phase 6).
-- Adds worker-fencing leases to the durable queue plus append-only attempt and
-- event history, and a transactional outbox for side-effect fan-out.

alter table server_jobs add column if not exists lease_token text;
alter table server_jobs add column if not exists lease_expires_at timestamptz;

create table if not exists job_attempts (
  id bigserial primary key,
  job_kind text not null,
  job_key text not null,
  attempt integer not null,
  lease_token text,
  status text not null default 'running'
    check (status in ('running', 'retry_scheduled', 'completed', 'failed', 'cancelled', 'lease_lost')),
  error_code text,
  error_message text,
  metadata jsonb not null default '{}'::jsonb,
  started_at timestamptz not null default now(),
  finished_at timestamptz,
  updated_at timestamptz not null default now(),
  constraint job_attempts_unique_attempt unique (job_kind, job_key, attempt)
);

create index if not exists job_attempts_job_idx
  on job_attempts (job_kind, job_key, attempt desc);
create index if not exists job_attempts_status_idx
  on job_attempts (status, started_at);

create table if not exists job_events (
  id bigserial primary key,
  job_kind text not null,
  job_key text not null,
  attempt integer,
  event_type text not null,
  payload jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);

create index if not exists job_events_job_idx
  on job_events (job_kind, job_key, created_at desc);
create index if not exists job_events_created_idx
  on job_events (created_at);

create table if not exists outbox_events (
  id uuid primary key default gen_random_uuid(),
  event_type text not null,
  aggregate_kind text not null,
  aggregate_key text not null,
  dedupe_key text,
  payload jsonb not null default '{}'::jsonb,
  status text not null default 'pending'
    check (status in ('pending', 'processing', 'delivered', 'failed')),
  attempts integer not null default 0,
  max_attempts integer not null default 5,
  next_attempt_at timestamptz not null default now(),
  last_error text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  delivered_at timestamptz
);

create unique index if not exists outbox_events_dedupe_key_idx
  on outbox_events (dedupe_key) where dedupe_key is not null;
create index if not exists outbox_events_due_idx
  on outbox_events (status, next_attempt_at);
create index if not exists outbox_events_aggregate_idx
  on outbox_events (aggregate_kind, aggregate_key, created_at desc);
