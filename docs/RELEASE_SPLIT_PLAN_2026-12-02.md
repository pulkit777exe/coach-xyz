# Release Split Plan (B4)

Date: 2026-12-02
Status: Proposed
Goal: Isolate intended changes into a clean worktree/branch and establish a reproducible release baseline. No release-readiness claim until clean-gate evidence exists.

## Current situation

- Workspace is dirty (`git status --short` shows 169 changed entries at time of writing).
- Many changes are pre-existing/unrelated to this session and must not be reverted/committed blindly.
- Session work is uncommitted and mixed into the same worktree.

## Principles

- Do not revert or discard unrelated dirty files.
- No silent behavior changes.
- Every behavior-changing implementation includes tests, audit coverage, and docs.
- No DB writes/backfills without a documented, verified plan.
- No release-readiness claim without clean-worktree gate, staging DB checks, CI parity, and applicable live smoke evidence.

## Proposed split strategy

### 1) Create a clean baseline worktree
```bash
# from repo root
git fetch origin
git worktree add ../coach-xyz-release-baseline origin/<release-base-branch>
cd ../coach-xyz-release-baseline
git status --short  # should be clean
```

### 2) Port changes in small, reviewable slices
Create one branch per slice from the clean baseline. Port only files relevant to that slice; run targeted checks per slice.

Recommended slice order (release blockers before V2 expansion):

1. **Policy/docs record**
   - `docs/DECISION_RECORD_2026-12-02.md`
   - `docs/DECISIONS_REVIEW.txt`
   - `docs/runbooks/release-gate-v2.md` updates
   - `docs/RELEASE_SPLIT_PLAN_2026-12-02.md`
   - Checks: markdown/text review; no code behavior.

2. **Scan/upload reliability hardening (behavior-preserving/defensive)**
   - `web-next/lib/sse.ts`
   - `web-next/lib/data/client.ts`
   - `web-next/lib/data/errors.ts`
   - `web-next/lib/scan.ts`
   - `web-next/lib/useScanFlow.ts`
   - `web-next/lib/chat.ts` (idle timeout)
   - `web-next/lib/__tests__/sse.test.ts`
   - `web-next/lib/__tests__/useScanFlow.test.tsx`
   - `engine/routes/scan.py`
   - `server/src/lib/ratelimit.ts`
   - `server/src/routes/scan.ts`
   - `server/tests/scanIntent.ratelimit.test.ts`
   - `server/.env.example`
   - Checks: web tsc/eslint/vitest targeted, server type-check/lint/bun targeted, engine py_compile/pytest targeted.

3. **Invite confirmation (A1 - behavior change, approved)**
   - `web-next/components/AcceptInviteClient.tsx`
   - `web-next/components/__tests__/AcceptInviteClient.dom.test.tsx`
   - Docs note: behavior change approved by A1.
   - Checks: web tsc/eslint/vitest targeted; manual QA for invite flow when env available.

4. **Authz A2 capability split (behavior change, approved)**
   - Server permission model, routes, tests, audit docs.
   - Web UI gating for cancel/delete/rename/reanalyze.
   - Must include tests, audit coverage, docs. Small PR; no broad refactor.

5. **Audit governance A5 (policy + enforcement minimum)**
   - `server/src/lib/audit.ts` / schema / emitters as needed.
   - Docs/runbook for retention 365 days configurable, required fields, redaction, review owner, alert channels.
   - Alerting/process hooks documented; code enforcement only where safe and verified.

6. **V2-B/V2-C safe increments (already implemented, observe-only/UI)**
   - Engine drill-card contract validation + telemetry.
   - Server analysis summary telemetry.
   - Web compare/detail polish, history filters, chat provenance, additive chat pagination.
   - Only after release blockers are under control.

## Known session-touched files (candidate list - verify before porting)

> This is a best-effort list from this session; verify with `git diff` and file review before copying into clean baseline.

### New/untracked
- `docs/DECISIONS_REVIEW.txt`
- `docs/DECISION_RECORD_2026-12-02.md`
- `docs/RELEASE_SPLIT_PLAN_2026-12-02.md`
- `server/src/lib/analysisSummaryTelemetry.ts`
- `server/tests/analysisSummaryTelemetry.test.ts`
- `server/tests/scanIntent.ratelimit.test.ts`
- `web-next/lib/pricing.ts`
- `web-next/lib/__tests__/useScanFlow.test.tsx`
- `web-next/components/__tests__/AcceptInviteClient.dom.test.tsx` (if created by subagent)
- `web-next/components/player/PlayerSidebarNav.tsx` (earlier session)

### Modified (session-touched candidates)
- `docs/runbooks/release-gate-v2.md`
- `engine/routes/scan.py`
- `engine/core/judge.py`
- `engine/core/result.py`
- `engine/core/summary_contract.py`
- `engine/tests/test_summary_contract.py`
- `server/.env.example`
- `server/src/lib/analyses.ts`
- `server/src/lib/audit.ts` (A5: correlation_id, redaction, retention config/prune)
- `server/src/lib/chatMessages.ts`
- `server/src/lib/dbSchema.ts` (A5: audit_logs.correlation_id)
- `server/src/lib/orgRoute.ts` (A5: auditOrg correlationId passthrough)
- `server/src/lib/permissions.ts` (A2: analysis.manage/delete)
- `server/src/lib/ratelimit.ts`
- `server/src/lib/workerLifecycle.ts` (A5: opt-in AUDIT_PRUNE_ENABLED sweep)
- `server/src/routes/auth.ts` (A2: analysis.manage/delete route checks)
- `server/src/routes/chat.ts`
- `server/src/routes/email.ts` (A3: pure allowlist helper export for testability)
- `server/src/routes/scan.ts`
- `server/tests/audit.test.ts` (A5)
- `server/tests/chatMessages.test.ts`
- `server/tests/emailInvite.test.ts` (A3)
- `server/tests/hardeningScope.test.ts` (A2, may be untracked in dirty worktree)
- `server/tests/permissions.test.ts` (A2)
- `server/tests/share.test.ts` (A4)
- `web-next/app/account/page.tsx`
- `web-next/app/dashboard/analyze/page.tsx`
- `web-next/app/dashboard/analyse/page.tsx`
- `web-next/app/dashboard/analysis/[id]/chat/page.tsx` (A2: pass capabilities)
- `web-next/app/dashboard/analysis/[id]/page.tsx` (A2: pass capabilities)
- `web-next/app/dashboard/history/page.tsx`
- `web-next/app/login/page.tsx`
- `web-next/app/pricing/page.tsx`
- `web-next/app/signup/page.tsx`
- `web-next/components/AcceptInviteClient.tsx`
- `web-next/components/AnalysisDetailClient.dom.test.tsx` (A2)
- `web-next/components/AnalysisDetailClient.tsx` (A2 gating)
- `web-next/components/AnalysisTitle.tsx` (A2 canRename)
- `web-next/components/ChatMessage.tsx`
- `web-next/components/DashboardNav.tsx`
- `web-next/components/HistoryChat.tsx`
- `web-next/components/LandingPage.tsx`
- `web-next/components/PlayerSelector.tsx`
- `web-next/components/analysis/ConversationHistorySidebar.tsx` (A2 canManageAnalysis, may be untracked)
- `web-next/components/dashboard/AnalyzeUploadCard.tsx`
- `web-next/components/dashboard/CoachHome.tsx`
- `web-next/components/dashboard/DashboardAnalyseClient.tsx`
- `web-next/components/dashboard/OwnerHome.tsx`
- `web-next/components/player/PlayerHub.tsx`
- `web-next/lib/__tests__/permissions.test.ts` (A2)
- `web-next/lib/__tests__/sse.test.ts`
- `web-next/lib/chat.ts`
- `web-next/lib/data/client.ts`
- `web-next/lib/data/errors.ts`
- `web-next/lib/members.ts` (A5 AuditLog.correlation_id)
- `web-next/lib/permissions.ts` (A2)
- `web-next/lib/scan.ts`
- `web-next/lib/sse.ts`
- `web-next/lib/useScanFlow.ts`

> **Caution:** Some of these files may also contain pre-existing dirty-worktree changes. Before porting, inspect `git diff -- <file>` in the dirty worktree and port only intended hunks, or recreate the change cleanly on baseline.

## Clean-gate checklist (per slice and before release claim)

```bash
npm run check
npm run build
cd server && bun test
cd web-next && bunx vitest run
cd engine && .venv/bin/pytest tests -q
```

Plus: Node/npm CI parity, Neon/staging DB smoke (B1), live smoke when unblocked (B3), manual QA evidence.

## Risks / notes

- Dirty worktree makes attribution hard; prefer recreating small changes on clean baseline over bulk-copying files.
- A2 (authz capabilities) is behavior-changing and must be tested carefully across roles.
- A5 (audit governance) includes process/policy elements; code enforcement should be limited to verified, safe changes.
- Do not claim release readiness until evidence is captured.
