// ── Database schema ──────────────────────────────────────────────────────────
// Every statement is idempotent (`if not exists` / guarded `alter`), so
// `ensureInitialized()` can run them on every boot and after a reconnect.
// Levels are dependency barriers: statements inside a level are independent
// and run together; the next level only starts once the previous one is done.
//
// `inList` only ever receives the literal enums below — reject anything else
// so a future non-constant argument cannot become SQL injection.
import {
  ATTENDANCE_STATUSES,
  EVENT_STATUSES,
  EVENT_TYPES,
  REPORT_TYPES,
  STUDENT_STATUSES,
} from './orgEnums'
import { USER_ROLES } from './userRoles'

const SAFE_VALUE = /^[a-z_]+$/

const inList = (values: readonly string[]): string => {
  for (const value of values) {
    if (!SAFE_VALUE.test(value)) {
      throw new Error(`Unsafe enum value in schema constraint: ${value}`)
    }
  }
  return `(${values.map((value) => `'${value}'`).join(',')})`
}

const USERS_ROLE_CHECK = inList(USER_ROLES)
const STUDENT_STATUS_CHECK = inList(STUDENT_STATUSES)
const EVENT_TYPE_CHECK = inList(EVENT_TYPES)
const EVENT_STATUS_CHECK = inList(EVENT_STATUSES)
const ATTENDANCE_STATUS_CHECK = inList(ATTENDANCE_STATUSES)
const REPORT_TYPE_CHECK = inList(REPORT_TYPES)

export const SCHEMA_LEVELS: readonly (readonly string[])[] = [
  // ── Level 1: tables without foreign keys ─────────────────────────────────
  [
    `create table if not exists video_conversations (
      session_token text primary key,
      file_name text not null,
      file_mime_type text not null,
      file_size_bytes bigint not null,
      player_count integer not null,
      players_json jsonb not null default '[]'::jsonb,
      scan_response_json jsonb not null default '{}'::jsonb,
      client_ip text,
      user_agent text,
      source text not null default 'web-next',
      supabase_project_url text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists analysis_history (
      server_job_id text primary key,
      engine_job_id text not null,
      session_token text,
      player_index integer,
      model text not null,
      stage integer,
      stage_name text,
      progress integer,
      complete boolean not null default false,
      video_ready boolean not null default false,
      summary_json jsonb,
      status_json jsonb,
      error_code text,
      error_message text,
      client_ip text,
      user_agent text,
      source text not null default 'web-next',
      supabase_project_url text,
      supabase_publishable_key text,
      requested_at timestamptz not null default now(),
      last_polled_at timestamptz,
      completed_at timestamptz,
      last_downloaded_at timestamptz,
      download_count integer not null default 0,
      display_name text,
      requested_by text,
      video_key text,
      reanalyzed_from_job_id text,
      analysis_kind text not null default 'standard',
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists findings (
      id text not null,
      server_job_id text not null,
      category text not null,
      start_ms bigint,
      end_ms bigint,
      confidence double precision,
      confidence_band text,
      severity text,
      observation text,
      feedback text,
      form_score double precision,
      evidence_frames jsonb not null default '[]'::jsonb,
      measured_at_timestamp double precision,
      model_versions jsonb not null default '{}'::jsonb,
      review_state text not null default 'auto',
      created_at timestamptz not null default now(),
      constraint findings_unique unique (server_job_id, id)
    );`,

    `create table if not exists training_objectives (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      student_id uuid,
      team_id uuid,
      finding_id text,
      analysis_job_id text,
      title text not null,
      description text,
      status text not null default 'active'
        check (status in ('active', 'done', 'archived')),
      due_on date,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists seasons (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      name text not null,
      starts_on date,
      ends_on date,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists matches (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      team_id uuid,
      season_id uuid,
      opponent text,
      match_on date,
      location text,
      result text,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists training_plans (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      team_id uuid,
      student_id uuid,
      title text not null,
      description text,
      status text not null default 'active'
        check (status in ('active', 'done', 'archived')),
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists wellness_checkins (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      student_id uuid not null,
      sleep_hours double precision,
      fatigue integer check (fatigue is null or (fatigue >= 1 and fatigue <= 5)),
      pain text,
      availability text,
      note text,
      created_by text,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists subscriptions (
      org_auth0_id text primary key,
      tier text not null default 'free'
        check (tier in ('free', 'pro', 'elite')),
      status text not null default 'active',
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists usage_records (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      kind text not null,
      quantity integer not null default 1,
      period_day date not null default current_date,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists analysis_stages (
      id uuid primary key default gen_random_uuid(),
      server_job_id text not null,
      stage integer,
      stage_name text,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists audit_logs (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      actor_auth0_id text,
      action text not null,
      resource_type text not null,
      resource_id text,
      result text,
      correlation_id text,
      meta jsonb not null default '{}'::jsonb,
      client_ip text,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists organizations (
      auth0_id text primary key,
      name text,
      created_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists org_members (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      member_auth0_id text,
      member_email text,
      role text not null check (role in ('owner','head_coach','junior_coach','player')),
      grants text[] not null default '{}',
      status text not null default 'active',
      invited_by text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint org_members_unique unique (org_auth0_id, member_auth0_id)
    );`,

    `create table if not exists org_invites (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      email text not null,
      role text not null,
      token_hash text not null unique,
      created_by text,
      expires_at timestamptz not null,
      accepted_at timestamptz,
      revoked_at timestamptz,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists teams (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text not null,
      name text not null,
      sport text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists coach_notifications (
      id uuid primary key default gen_random_uuid(),
      auth0_id text not null,
      type text not null,
      title text not null,
      body text,
      data jsonb not null default '{}'::jsonb,
      read boolean not null default false,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists videos (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text,
      storage_key text not null unique,
      session_token text,
      file_name text,
      mime_type text,
      size_bytes bigint,
      duration_s double precision,
      width integer,
      height integer,
      has_audio boolean,
      status text not null default 'uploaded'
        check (status in ('uploaded', 'scanning', 'ready', 'failed', 'expired')),
      uploaded_by text,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists player_events (
      id uuid primary key default gen_random_uuid(),
      org_auth0_id text,
      server_job_id text,
      student_id uuid,
      category text not null,
      event_at_s double precision,
      form_score double precision,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists clips (
      id uuid primary key default gen_random_uuid(),
      server_job_id text not null,
      finding_id text,
      label text not null,
      start_ms integer not null check (start_ms >= 0),
      end_ms integer not null check (end_ms > start_ms),
      created_by text,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists coach_users (
      id uuid primary key default gen_random_uuid(),
      auth0_id text unique not null,
      email text,
      name text,
      nickname text,
      picture text,
      email_verified boolean default false,
      linked_auth0_ids text[] default '{}',
      role text not null default 'coach'
        constraint coach_users_role_check check (role in ${USERS_ROLE_CHECK}),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists chat_messages (
      id uuid primary key default gen_random_uuid(),
      server_job_id text not null,
      auth0_id text not null,
      role text not null check (role in ('user', 'assistant', 'system')),
      content text not null,
      timestamp_refs jsonb,
      event_refs jsonb,
      created_at timestamptz not null default now()
    );`,

    `create table if not exists students (
      id uuid primary key default gen_random_uuid(),
      auth0_id text not null,
      full_name text not null,
      email text,
      phone text,
      sport text,
      "position" text,
      jersey_number integer,
      date_of_birth date,
      gender text,
      guardian_name text,
      guardian_phone text,
      notes text,
      status text not null default 'active'
        check (status in ${STUDENT_STATUS_CHECK}),
      joined_on date,
      account_auth0_id text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists schedule_events (
      id uuid primary key default gen_random_uuid(),
      auth0_id text not null,
      team_id uuid,
      title text not null,
      event_type text not null default 'practice'
        check (event_type in ${EVENT_TYPE_CHECK}),
      starts_at timestamptz not null,
      ends_at timestamptz,
      location text,
      description text,
      status text not null default 'scheduled'
        check (status in ${EVENT_STATUS_CHECK}),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists share_tokens (
      token text primary key,
      token_hash text,
      auth0_id text not null,
      server_job_id text not null,
      created_at timestamptz not null default now(),
      expires_at timestamptz not null
    );`,

    `create table if not exists ai_report_jobs (
      report_job_id text primary key,
      auth0_id text not null,
      status text not null default 'queued' check (status in ('queued', 'running', 'done', 'failed')),
      progress integer not null default 0,
      report_id uuid,
      error text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists server_jobs (
      kind text not null check (kind in ('analysis', 'ai_report')),
      key text not null,
      payload jsonb not null default '{}'::jsonb,
      priority integer not null default 0,
      status text not null default 'queued' check (status in ('queued', 'processing', 'completed', 'failed')),
      attempts integer not null default 0,
      max_attempts integer not null default 3,
      next_attempt_at timestamptz not null default now(),
      last_error text,
      started_at timestamptz,
      finished_at timestamptz,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      primary key (kind, key)
    );`,
  ],

  // ── Level 2: tables with foreign-key dependencies ─────────────────────────────────
  [
    `create table if not exists coach_finding_reviews (
      server_job_id text not null,
      finding_id text not null,
      review_state text not null check (review_state in ('approved', 'flagged')),
      correction text,
      reviewed_by text not null,
      reviewed_at timestamptz not null default now(),
      primary key (server_job_id, finding_id),
      foreign key (server_job_id) references analysis_history(server_job_id) on delete cascade
    );`,

    `create table if not exists attendance (
      id uuid primary key default gen_random_uuid(),
      auth0_id text not null,
      student_id uuid not null references students(id) on delete cascade,
      session_date date not null,
      status text not null
        check (status in ${ATTENDANCE_STATUS_CHECK}),
      note text,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      constraint attendance_auth0_student_session_unique
        unique (auth0_id, student_id, session_date)
    );`,

    `create table if not exists coach_reports (
      id uuid primary key default gen_random_uuid(),
      auth0_id text not null,
      student_id uuid references students(id) on delete set null,
      report_type text not null default 'progress'
        check (report_type in ${REPORT_TYPE_CHECK}),
      title text not null,
      period_start date,
      period_end date,
      content_json jsonb not null default '{}'::jsonb,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );`,

    `create table if not exists performance_metrics (
      id uuid primary key default gen_random_uuid(),
      auth0_id text not null,
      student_id uuid not null references students(id) on delete cascade,
      metric_key text not null,
      metric_value numeric not null,
      unit text,
      source_analysis_id text,
      measured_at timestamptz not null default now(),
      created_at timestamptz not null default now(),
      constraint performance_auth0_student_metric_unique
        unique (auth0_id, student_id, metric_key, measured_at)
    );`,

    `create table if not exists team_memberships (
      id uuid primary key default gen_random_uuid(),
      team_id uuid not null references teams (id) on delete cascade,
      member_auth0_id text,
      student_id uuid,
      role text not null default 'player'
        check (role in ('coach', 'player')),
      created_at timestamptz not null default now(),
      constraint team_memberships_unique unique (team_id, member_auth0_id, student_id),
      constraint team_memberships_target_check
        check (member_auth0_id is not null or student_id is not null)
    );`,
  ],

  // ── Level 3: column migrations ───────────────────────────────────────────
  // Every `add column` lives here, one level before the indexes that reference
  // those columns. Keeping both in the same Promise.all level raced on fresh
  // databases: `create index ... (auth0_id)` could run before the column
  // existed and abort the whole init.
  [
    `alter table coach_users add column if not exists role text not null default 'coach';`,
    `alter table coach_users add column if not exists linked_auth0_ids text[] default '{}';`,

    `alter table video_conversations add column if not exists auth0_id text;`,
    `alter table analysis_history add column if not exists auth0_id text;`,
    `alter table analysis_history add column if not exists display_name text;`,
    `alter table analysis_history add column if not exists requested_by text;`,
    `alter table analysis_history add column if not exists student_id uuid;`,
    `alter table analysis_history add column if not exists video_key text;`,
    `alter table analysis_history add column if not exists reanalyzed_from_job_id text;`,
    `alter table analysis_history add column if not exists analysis_kind text not null default 'standard';`,
    // Optional client-supplied retry key. Nullable so every existing row stays valid.
    `alter table analysis_history add column if not exists idempotency_key text;`,

    `alter table students add column if not exists account_auth0_id text;`,
    // Team assignment must exist before any student query runs — the teams
    // module also carries this alter, but lazy DDL there loses the race when
    // student routes are hit first (smoke caught it).
    `alter table students add column if not exists team_id uuid;`,
    `alter table schedule_events add column if not exists team_id uuid;`,
    `alter table matches add column if not exists demo_fixture_id text;`,
    `alter table share_tokens add column if not exists token_hash text;`,
    `alter table training_objectives add column if not exists followup_analysis_job_id text;`,
    `alter table training_objectives add column if not exists followup_submitted_at timestamptz;`,
  ],

  // ── Level 4: constraints and indexes ─────────────────────────────────────
  [
    `create index if not exists idx_clips_server_job_id on clips (server_job_id);`,
    `create index if not exists share_tokens_expires_idx on share_tokens (expires_at);`,
    `create index if not exists server_jobs_due_idx
      on server_jobs (kind, status, priority, next_attempt_at)
      where status = 'queued';`,

    `create index if not exists idx_video_conversations_created_at
      on video_conversations (created_at desc);`,
    `create index if not exists idx_analysis_history_requested_at
      on analysis_history (requested_at desc);`,
    `create index if not exists idx_analysis_history_session_token
      on analysis_history (session_token);`,
    `create index if not exists idx_findings_server_job_id
      on findings (server_job_id);`,
    `create index if not exists idx_findings_created_at
      on findings (created_at desc);`,
    `create index if not exists idx_objectives_org_student
      on training_objectives (org_auth0_id, student_id);`,
    `create index if not exists idx_wellness_org_student
      on wellness_checkins (org_auth0_id, student_id);`,
    `create index if not exists idx_usage_org_day
      on usage_records (org_auth0_id, period_day);`,
    `create index if not exists idx_stages_job
      on analysis_stages (server_job_id, created_at);`,
    `alter table audit_logs add column if not exists correlation_id text;`,
    `create index if not exists idx_audit_logs_org_created
      on audit_logs (org_auth0_id, created_at desc);`,
    `create index if not exists idx_audit_logs_correlation_id
      on audit_logs (correlation_id);`,
    `create index if not exists idx_videos_storage_key
      on videos (storage_key);`,
    `create index if not exists idx_videos_session
      on videos (session_token);`,
    `create index if not exists idx_player_events_job
      on player_events (server_job_id);`,
    `create index if not exists idx_player_events_student_time
      on player_events (student_id, event_at_s);`,
    `create index if not exists idx_users_auth0_id
      on coach_users (auth0_id);`,
    `create index if not exists idx_users_email
      on coach_users (email);`,

    `do $$
    begin
      if not exists (
        select 1 from pg_constraint where conname = 'coach_users_role_check'
      ) then
        alter table coach_users add constraint coach_users_role_check
          check (role in ${USERS_ROLE_CHECK});
      end if;
    end $$;`,

    `create index if not exists idx_video_conversations_auth0_id
      on video_conversations (auth0_id);`,
    `create index if not exists idx_analysis_history_auth0_id
      on analysis_history (auth0_id);`,

    `create index if not exists idx_chat_messages_server_job_id
      on chat_messages (server_job_id);`,
    `create index if not exists idx_chat_messages_auth0_id
      on chat_messages (auth0_id);`,
    `create index if not exists idx_students_auth0_id
      on students (auth0_id);`,
    `create index if not exists idx_students_account_auth0_id
      on students (account_auth0_id);`,
    `create index if not exists idx_students_team_id
      on students (team_id);`,

    `create index if not exists idx_attendance_auth0_id
      on attendance (auth0_id);`,
    `create index if not exists idx_attendance_session_date
      on attendance (session_date);`,
    `create index if not exists idx_schedule_auth0_id
      on schedule_events (auth0_id);`,
    `create index if not exists idx_schedule_starts_at
      on schedule_events (starts_at);`,
    `create index if not exists idx_schedule_team_id
      on schedule_events (team_id);`,
    `create index if not exists idx_reports_auth0_id
      on coach_reports (auth0_id);`,
    `create index if not exists idx_reports_student_id
      on coach_reports (student_id);`,
    `create index if not exists idx_perf_auth0_id
      on performance_metrics (auth0_id);`,
    `create index if not exists idx_perf_student
      on performance_metrics (student_id, metric_key, measured_at desc);`,

    `do $$
    begin
      if not exists (
        select 1 from pg_constraint
        where conname = 'attendance_auth0_student_session_unique'
      ) then
        alter table attendance add constraint attendance_auth0_student_session_unique
          unique (auth0_id, student_id, session_date);
      end if;
      alter table attendance drop constraint if exists attendance_student_id_session_date_key;
    end $$;`,

    `do $$
    begin
      if not exists (
        select 1 from pg_constraint
        where conname = 'performance_auth0_student_metric_unique'
      ) then
        alter table performance_metrics add constraint performance_auth0_student_metric_unique
          unique (auth0_id, student_id, metric_key, measured_at);
      end if;
      alter table performance_metrics drop constraint if exists performance_metrics_student_id_metric_key_measured_at_key;
    end $$;`,

    `create index if not exists idx_analysis_history_student_id
      on analysis_history (student_id);`,

    // Org members: one sequential DO block so the legacy-role rewrite cannot
    // race the constraint that permits the new roles.
    `do $$
    declare r record;
    begin
      alter table org_members add column if not exists grants text[] not null default '{}';

      for r in
        select conname
        from pg_constraint
        where conrelid = 'org_members'::regclass
          and contype = 'c'
          and pg_get_constraintdef(oid) ilike '%role%'
      loop
        execute format('alter table org_members drop constraint %I', r.conname);
      end loop;

      update org_members
      set grants = array_append(coalesce(grants, '{}'), 'medical.read')
      where role = 'medical'
        and not ('medical.read' = any(coalesce(grants, '{}')));

      update org_members set role = 'head_coach' where role in ('admin', 'coach');
      update org_members set role = 'junior_coach'
      where role in ('assistant_coach', 'analyst', 'medical');

      if not exists (
        select 1 from pg_constraint where conname = 'org_members_role_check'
      ) then
        alter table org_members add constraint org_members_role_check
          check (role in ('owner','head_coach','junior_coach','player'));
      end if;
    end $$;`,

    `create index if not exists idx_org_members_org_auth0_id
      on org_members (org_auth0_id);`,
    `create index if not exists idx_org_members_member_auth0_id
      on org_members (member_auth0_id);`,
    `create index if not exists idx_org_invites_org_auth0_id
      on org_invites (org_auth0_id);`,
    `create index if not exists idx_org_invites_token_hash
      on org_invites (token_hash);`,
    `create index if not exists idx_teams_org_auth0_id
      on teams (org_auth0_id);`,
    `create index if not exists idx_team_memberships_team_id
      on team_memberships (team_id);`,
    `create index if not exists idx_team_memberships_member
      on team_memberships (member_auth0_id);`,
    `create index if not exists idx_notifications_auth0_created
      on coach_notifications (auth0_id, created_at desc);`,
    `create unique index if not exists share_tokens_token_hash_idx
      on share_tokens (token_hash) where token_hash is not null;`,
  ],
  [
    `do $migration$
    begin
      perform pg_advisory_xact_lock(hashtext('coachxyz_server_jobs_state_check'));
      if not exists (
        select 1 from pg_constraint
        where conrelid = 'server_jobs'::regclass and conname = 'server_jobs_state_check'
      ) then
        alter table server_jobs drop constraint if exists server_jobs_status_check;
        alter table server_jobs add constraint server_jobs_state_check
          check (status in ('queued', 'processing', 'completed', 'failed', 'cancelled'));
      end if;
    end $migration$;`,
    `alter table usage_records add column if not exists analysis_job_id text;`,
    `alter table usage_records add column if not exists source_analysis_job_id text;`,
  ],
  [
    `create unique index if not exists usage_records_analysis_job_idx
      on usage_records (analysis_job_id) where analysis_job_id is not null;`,
    `create index if not exists usage_records_source_analysis_idx
      on usage_records (source_analysis_job_id, created_at desc)
      where source_analysis_job_id is not null;`,
    `create index if not exists analysis_history_reanalysis_source_idx
      on analysis_history (reanalyzed_from_job_id, requested_at desc)
      where reanalyzed_from_job_id is not null;`,
    // One job per (caller, retry key). The scope falls back to the client IP
    // for anonymous callers so a retried anonymous submit also dedupes; the
    // key is an unguessable client UUID, never an authorization signal.
    `create unique index if not exists analysis_history_idempotency_caller_idx
      on analysis_history ((coalesce(auth0_id, client_ip, 'anonymous')), (coalesce(requested_by, '')), idempotency_key)
      where idempotency_key is not null;`,
    `drop index if exists analysis_history_idempotency_idx;`,
    `create table if not exists coachxyz_schema_migrations (
      name text primary key,
      applied_at timestamptz not null default now()
    );`,
  ],
  [
    `do $migration$
    begin
      perform pg_advisory_xact_lock(hashtext('coachxyz_copy_legacy_reports'));
      if exists (
        select 1 from pg_class c join pg_constraint fk on fk.conrelid = c.oid
        where c.oid = to_regclass('reports') and c.relkind in ('r', 'p')
          and fk.contype = 'f' and fk.confrelid = 'students'::regclass
      ) and not exists (
        select 1 from coachxyz_schema_migrations where name = 'copy_legacy_reports'
      ) then
        insert into coach_reports (
          id, auth0_id, student_id, report_type, title, period_start, period_end,
          content_json, created_at, updated_at
        )
        select id, auth0_id, student_id, report_type, title, period_start, period_end,
               content_json, created_at, updated_at
        from reports
        on conflict (id) do nothing;
        insert into coachxyz_schema_migrations (name) values ('copy_legacy_reports');
      end if;
    end $migration$;`,
  ],
  [
    `do $migration$
    declare
      target record;
    begin
      perform pg_advisory_xact_lock(hashtext('coachxyz_normalize_json_documents'));
      if not exists (
        select 1 from coachxyz_schema_migrations where name = 'normalize_json_documents'
      ) then
        for target in select * from (values
          ('server_jobs', 'payload'),
          ('analysis_history', 'summary_json'),
          ('analysis_history', 'status_json'),
          ('video_conversations', 'players_json'),
          ('video_conversations', 'scan_response_json'),
          ('coach_reports', 'content_json'),
          ('findings', 'evidence_frames'),
          ('findings', 'model_versions'),
          ('chat_messages', 'timestamp_refs'),
          ('chat_messages', 'event_refs'),
          ('coach_notifications', 'data'),
          ('audit_logs', 'meta')
        ) as columns(relation_name, column_name)
        loop
          execute format(
            'update %1$I set %2$I = (%2$I #>> ''{}'')::jsonb '
            'where case when jsonb_typeof(%2$I) = ''string'' '
            'and pg_input_is_valid(%2$I #>> ''{}'', ''jsonb'') '
            'then jsonb_typeof((%2$I #>> ''{}'')::jsonb) in (''object'', ''array'') else false end',
            target.relation_name, target.column_name
          );
        end loop;
        insert into coachxyz_schema_migrations (name) values ('normalize_json_documents');
      end if;
    end $migration$;`,
  ],
  [
    `create table if not exists privacy_requests (
      id uuid primary key default gen_random_uuid(),
      account_auth0_id text not null,
      kind text not null check (kind in ('access', 'correction', 'deletion', 'processing_preferences')),
      status text not null default 'pending' check (status in ('pending', 'in_review', 'completed', 'declined')),
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now(),
      reviewed_by text
    );`,
  ],
  [
    `create unique index if not exists privacy_requests_one_open
      on privacy_requests (account_auth0_id, kind)
      where status in ('pending', 'in_review');`,
    `create index if not exists privacy_requests_account_idx
      on privacy_requests (account_auth0_id, created_at desc);`,
  ],
]

// ── Schema version ──────────────────────────────────────────────────────────
// Bump when SCHEMA_LEVELS gains a change. The stored version is a downgrade
// guard: an older build refuses to run against a newer database.
export const SCHEMA_VERSION = 3

export type SchemaVersionVerdict = 'fresh' | 'upgrade' | 'current' | 'too-new'

export const schemaVersionVerdict = (
  dbVersion: number | null | undefined,
  codeVersion: number = SCHEMA_VERSION,
): SchemaVersionVerdict => {
  if (dbVersion === null || dbVersion === undefined) return 'fresh'
  if (dbVersion > codeVersion) return 'too-new'
  if (dbVersion < codeVersion) return 'upgrade'
  return 'current'
}
