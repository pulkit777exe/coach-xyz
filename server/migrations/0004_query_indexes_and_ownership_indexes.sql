-- Additive composite indexes for org/player-scoped reads and durable queue
-- maintenance (Architecture V2 Phase 3 integrity audit). Safe to apply online:
-- indexes only; no column or constraint changes, no data rewrite.

create index if not exists idx_chat_messages_job_owner_created
  on chat_messages (server_job_id, auth0_id, created_at);

create index if not exists idx_analysis_history_owner_requested
  on analysis_history (auth0_id, requested_at desc);

create index if not exists idx_analysis_history_owner_student_requested
  on analysis_history (auth0_id, student_id, requested_at desc)
  where student_id is not null;

create index if not exists idx_notifications_owner_unread_created
  on coach_notifications (auth0_id, read, created_at desc);

create index if not exists idx_clips_job_created
  on clips (server_job_id, created_at);

create index if not exists idx_reports_owner_created
  on coach_reports (auth0_id, created_at desc);

create index if not exists idx_wellness_owner_student_created
  on wellness_checkins (org_auth0_id, student_id, created_at desc);

create index if not exists idx_findings_job_created
  on findings (server_job_id, created_at desc);

create index if not exists idx_share_tokens_job_owner
  on share_tokens (server_job_id, auth0_id);

create index if not exists idx_server_jobs_active_lease
  on server_jobs (lease_expires_at)
  where status = 'processing';
