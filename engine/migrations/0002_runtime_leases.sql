-- Runtime ownership is independent of the historical import manifest.
alter table coachxyz_engine.jobs add column if not exists attempt_token text;
alter table coachxyz_engine.jobs add column if not exists lease_until double precision;
create index if not exists engine_jobs_claimable on coachxyz_engine.jobs (state, lease_until, created_at);
create table if not exists coachxyz_engine.execution_attempts (
  token text primary key,
  job_id text not null,
  started_at double precision not null,
  finished_at double precision
);
create index if not exists engine_attempts_finished on coachxyz_engine.execution_attempts (finished_at);
create index if not exists engine_attempts_job on coachxyz_engine.execution_attempts (job_id);
