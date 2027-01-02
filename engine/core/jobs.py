"""Jobs: queued -> running -> completed | failed | cancelled.

State lives in SQLite or shared PostgreSQL, so a restart picks up where it left off. Every change
is announced as an event (see events.py); the server never has to poll.
"""

import hashlib
import json
import logging
import re
import shutil
import threading
import time
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from . import artifacts, config, context, db, events, postgres_state, storage, telemetry
from .errors import Cancelled, EngineError, invalid, not_found

log = logging.getLogger("engine.jobs")
_pool: ThreadPoolExecutor | None = None
_scheduler: threading.Thread | None = None
_scheduler_stop = threading.Event()
_pool_lock = threading.Lock()

ACTIVE = ("queued", "running")


def _validate_id(job_id: str) -> None:
    if job_id in (".", "..") or not re.fullmatch(r"[A-Za-z0-9_.:-]{1,80}", job_id):
        raise invalid("bad job id")


def pool() -> ThreadPoolExecutor:
    global _pool
    with _pool_lock:
        if _pool is None:
            _pool = ThreadPoolExecutor(
                max_workers=config.settings.workers, thread_name_prefix="job"
            )
        return _pool


def shutdown() -> None:
    global _pool, _scheduler
    _scheduler_stop.set()
    if _scheduler is not None:
        _scheduler.join()
        _scheduler = None
    if _pool is not None:
        _pool.shutdown(wait=True, cancel_futures=True)
        _pool = None


def get(job_id: str) -> dict | None:
    row = db.one("SELECT * FROM jobs WHERE id=?", (job_id,))
    if not row:
        return None
    row["params"] = json.loads(row["params"])
    row["degraded"] = json.loads(row["degraded"])
    row["error"] = json.loads(row["error"]) if row["error"] else None
    return row


def require(job_id: str) -> dict:
    job = get(job_id)
    if job is None:
        raise not_found("JOB_NOT_FOUND", "Job not found.")
    return job


def view(job: dict) -> dict:
    keys = (
        "id",
        "state",
        "stage",
        "progress",
        "error",
        "degraded",
        "attempts",
        "created_at",
        "started_at",
        "finished_at",
    )
    out = {k: job[k] for k in keys}
    out["meta"] = job["params"].get("meta", {})
    return out


def export_id(parent_id: str) -> str:
    return "export-" + hashlib.sha256(parent_id.encode()).hexdigest()


def lock_job(job_id: str) -> None:
    if postgres_state.enabled():
        db.one("SELECT id FROM jobs WHERE id=? FOR UPDATE", (job_id,))


def retire_export(parent_id: str) -> bool:
    """Run inside the parent's deletion transaction.

    Active export attempts must finish cancellation before their parent and
    retained source can be removed. The caller commits the cancellation.
    """
    child_id = export_id(parent_id)
    lock_job(child_id)
    child = get(child_id)
    if not child or child["params"].get("export_parent") != parent_id:
        return True
    if child["state"] == "running":
        db.run("UPDATE jobs SET cancel=1 WHERE id=?", (child_id,))
        return False
    artifacts.delete_bytes(child_id)
    artifacts.delete_for_job(child_id)
    db.run("DELETE FROM events WHERE stream=?", (child_id,))
    db.run("DELETE FROM jobs WHERE id=?", (child_id,))
    return True


def create(
    job_id: str, params: dict | Callable[[], dict], callback_url: str = ""
) -> dict:
    """Idempotent: creating an existing id returns the existing job."""
    _validate_id(job_id)
    callback_url = events.safe_callback_url(callback_url)
    with db.transaction():
        if (existing := get(job_id)) is not None:
            return existing
        if callable(params):
            params = params()
        created = db.run(
            "INSERT INTO jobs(id, state, params, callback_url, created_at) VALUES (?,?,?,?,?) "
            "ON CONFLICT(id) DO NOTHING",
            (job_id, "queued", db.dumps(params), callback_url, time.time()),
        ).rowcount
        if created:
            events.emit(job_id, "job.queued", {"meta": params.get("meta", {})})
    if created:
        submit(job_id)
    return require(job_id)


def submit(job_id: str) -> None:
    if not postgres_state.enabled():
        pool().submit(_run, job_id)


def start_scheduler() -> None:
    global _scheduler
    if not postgres_state.enabled() or _scheduler is not None:
        return
    _scheduler_stop.clear()
    _scheduler = threading.Thread(
        target=_schedule, name="engine-scheduler", daemon=True
    )
    _scheduler.start()


def _schedule() -> None:
    active = {}
    while not _scheduler_stop.is_set():
        for job_id, future in list(active.items()):
            if future.done():
                del active[job_id]
                try:
                    future.result()
                except Exception:
                    log.exception("engine attempt failed outside computation")
        try:
            recover_expired()
            capacity = config.settings.workers - len(active)
            if capacity > 0:
                candidates = db.rows(
                    "SELECT id FROM jobs WHERE state='queued' ORDER BY created_at, id LIMIT ?",
                    (capacity + len(active),),
                )
                for row in candidates:
                    job_id = row["id"]
                    if job_id not in active and len(active) < config.settings.workers:
                        active[job_id] = pool().submit(_run, job_id)
        except Exception:
            log.exception("shared engine scheduler tick failed")
        _scheduler_stop.wait(0.5)


def _heartbeat(job_id: str, token: str, stop: threading.Event) -> None:
    interval = max(1, config.settings.lease_seconds / 3)
    while not stop.wait(interval):
        try:
            if not db.run(
                "UPDATE jobs SET lease_until=extract(epoch from clock_timestamp())+? "
                "WHERE id=? AND attempt_token=? AND state='running' AND lease_until>extract(epoch from clock_timestamp())",
                (config.settings.lease_seconds, job_id, token),
            ).rowcount:
                return
        except Exception:
            log.exception("engine execution heartbeat failed")


def set_stage(job_id: str, stage: str, progress: int) -> None:
    db.run("UPDATE jobs SET stage=?, progress=? WHERE id=?", (stage, progress, job_id))


def degrade(job_id: str, component: str, reason: str) -> None:
    job = get(job_id)
    if job and component not in job["degraded"]:
        db.run(
            "UPDATE jobs SET degraded=? WHERE id=?",
            (db.dumps([*job["degraded"], component]), job_id),
        )
        events.emit(job_id, "job.degraded", {"component": component, "reason": reason})


def is_cancelled(job_id: str) -> bool:
    if postgres_state.enabled():
        postgres_state.check_claim()
    row = db.one("SELECT cancel FROM jobs WHERE id=?", (job_id,))
    return bool(row and row["cancel"])


def cancel(job_id: str, reserve_missing: bool = False) -> dict:
    _validate_id(job_id)
    with db.transaction():
        job = get(job_id)
        if job is None and reserve_missing:
            now = time.time()
            db.run(
                "INSERT INTO jobs(id, state, params, cancel, created_at, finished_at) "
                "VALUES (?, 'cancelled', '{}', 1, ?, ?)",
                (job_id, now, now),
            )
            events.emit(job_id, "job.cancelled", {})
        elif job is None:
            return require(job_id)
        elif job["state"] == "queued":
            db.run(
                "UPDATE jobs SET state='cancelled', cancel=1, finished_at=? WHERE id=?",
                (time.time(), job_id),
            )
            events.emit(job_id, "job.cancelled", {})
        elif job["state"] == "running":
            db.run("UPDATE jobs SET cancel=1 WHERE id=?", (job_id,))
    return require(job_id)


def retry(job_id: str) -> dict:
    with db.transaction():
        job = require(job_id)
        if job["state"] not in ("failed", "cancelled"):
            return job
        if job["state"] == "cancelled" and not job["params"]:
            raise EngineError("JOB_CANCELLED", "This analysis was removed.", status=409)
        db.run(
            "UPDATE jobs SET state='queued', error=NULL, cancel=0, progress=0, stage='', finished_at=NULL, "
            "degraded='[]' WHERE id=?",
            (job_id,),
        )
        artifacts.delete_for_job(job_id)
        events.emit(job_id, "job.queued", {"retry": True})
    submit(job_id)
    return require(job_id)


def work_dir(job_id: str):
    base = config.settings.data_dir / "work" / job_id
    claim = postgres_state.current_claim()
    return base / claim[1] if claim else base


def _finish(
    job_id: str,
    state: str,
    error: dict | None = None,
    event: tuple[str, dict] | None = None,
) -> str:
    """Set the final state and announce it in one transaction, so a reader never sees one without the other."""
    with db.transaction():
        if is_cancelled(job_id):
            state, error, event = "cancelled", None, ("job.cancelled", {})
        # A terminal state permits retry/deletion immediately. Complete all
        # attempt-owned cleanup before exposing it to another request.
        _validate_id(job_id)
        if not postgres_state.enabled() or postgres_state.current_claim():
            shutil.rmtree(work_dir(job_id), ignore_errors=True)
        if state == "cancelled":
            try:
                artifacts.delete_bytes(job_id)
                artifacts.delete_for_job(job_id)
            except Exception:
                log.exception("failed to remove cancelled job artifacts: %s", job_id)
        if postgres_state.enabled():
            db.run(
                "UPDATE execution_attempts SET finished_at=? WHERE token=(SELECT attempt_token FROM jobs WHERE id=?)",
                (time.time(), job_id),
            )
            db.run(
                "UPDATE jobs SET state=?, error=?, finished_at=?, lease_until=NULL WHERE id=?",
                (state, db.dumps(error) if error else None, time.time(), job_id),
            )
        else:
            db.run(
                "UPDATE jobs SET state=?, error=?, finished_at=? WHERE id=?",
                (state, db.dumps(error) if error else None, time.time(), job_id),
            )
        if event:
            events.emit(job_id, *event)
    return state


def _run(job_id: str) -> None:
    job_token = context.set_job_id(job_id)
    try:
        _run_claimed(job_id)
    finally:
        context.reset_job_id(job_token)


def _run_claimed(job_id: str) -> None:
    from . import pipeline

    started = time.time()
    attempt = uuid.uuid4().hex if postgres_state.enabled() else None
    with db.transaction():
        job = get(job_id)
        if not job or job["state"] != "queued":
            return
        if attempt is not None:
            claimed = db.run(
                "UPDATE jobs SET state='running', started_at=?, attempts=attempts+1, attempt_token=?, "
                "lease_until=extract(epoch from clock_timestamp())+? WHERE id=? AND state='queued' AND cancel=0",
                (started, attempt, config.settings.lease_seconds, job_id),
            ).rowcount
        else:
            claimed = db.run(
                "UPDATE jobs SET state='running', started_at=?, attempts=attempts+1 "
                "WHERE id=? AND state='queued' AND cancel=0",
                (started, job_id),
            ).rowcount
        if not claimed:
            return
        if attempt is not None:
            db.run(
                "INSERT INTO execution_attempts(token,job_id,started_at) VALUES (?,?,?)",
                (attempt, job_id, started),
            )
        events.emit(job_id, "job.started", {"attempt": job["attempts"] + 1})
    claim_context = postgres_state.claim_context(job_id, attempt) if attempt else None
    heartbeat_stop = threading.Event()
    heartbeat = None
    if attempt:
        heartbeat = threading.Thread(
            target=_heartbeat, args=(job_id, attempt, heartbeat_stop), daemon=True
        )
        heartbeat.start()
    outcome_state = "failed"
    try:
        headline = pipeline.run(job_id, job["params"])
        db.run("UPDATE jobs SET progress=100 WHERE id=?", (job_id,))
        done = {
            "duration_ms": int((time.time() - started) * 1000),
            "degraded": get(job_id)["degraded"],
            "summary": headline,
        }
        outcome_state = _finish(job_id, "completed", event=("job.completed", done))
    except postgres_state.LeaseLost:
        outcome_state = "lease_lost"
    except Cancelled:
        outcome_state = _finish(job_id, "cancelled", event=("job.cancelled", {}))
    except EngineError as exc:
        log.warning("job %s failed: %s %s", job_id, exc.code, exc.message)
        outcome_state = _finish(
            job_id, "failed", exc.to_dict(), ("job.failed", exc.to_dict())
        )
    except Exception:
        log.exception("job %s crashed", job_id)
        err = EngineError(
            "INTERNAL_ERROR", "Unexpected analysis error.", retryable=True, status=500
        ).to_dict()
        outcome_state = _finish(job_id, "failed", err, ("job.failed", err))
    finally:
        heartbeat_stop.set()
        if heartbeat is not None:
            heartbeat.join()
        if claim_context is not None:
            shutil.rmtree(work_dir(job_id), ignore_errors=True)
            postgres_state.reset_claim(claim_context)
        telemetry.record_job_outcome(outcome_state)
        telemetry.record_job_duration(time.time() - started)


def recover_expired() -> int:
    """Reclaim only expired PostgreSQL attempts, never a healthy replica's work."""
    count = 0
    with db.transaction():
        stale = db.rows(
            "SELECT id, attempts, cancel, attempt_token FROM jobs WHERE state='running' AND (lease_until IS NULL OR lease_until <= extract(epoch from clock_timestamp())) ORDER BY created_at LIMIT 100"
        )
        for row in stale:
            job_id = row["id"]
            db.run(
                "UPDATE execution_attempts SET finished_at=? WHERE token=?",
                (time.time(), row["attempt_token"]),
            )
            if row["cancel"] or row["attempts"] >= 3:
                error = EngineError(
                    "INTERNAL_ERROR",
                    "Analysis worker disconnected repeatedly.",
                    retryable=True,
                ).to_dict()
                _finish(
                    job_id,
                    "cancelled" if row["cancel"] else "failed",
                    error,
                    ("job.failed", error),
                )
            else:
                artifacts.delete_for_job(job_id)
                db.run(
                    "UPDATE jobs SET state='queued', lease_until=NULL, progress=0, stage='', degraded='[]' WHERE id=?",
                    (job_id,),
                )
                events.emit(job_id, "job.queued", {"recovered": True})
            count += 1
    return count


def recover() -> int:
    """Re-queue jobs a previous process left unfinished."""
    if postgres_state.enabled():
        return recover_expired()
    stale = db.rows(
        "SELECT id FROM jobs WHERE state IN ('queued','running') ORDER BY created_at"
    )
    for row in stale:
        if is_cancelled(row["id"]):
            _finish(row["id"], "cancelled", event=("job.cancelled", {}))
        else:
            db.run("UPDATE jobs SET state='queued' WHERE id=?", (row["id"],))
            submit(row["id"])
    return len(stale)


def purge(*, preview: bool = False) -> int:
    """Delete expired terminal jobs and results, serializing against retries."""
    cutoff = time.time() - config.settings.result_ttl_s
    predicate = "state IN ('completed','failed','cancelled') AND finished_at < ?"
    if preview:
        return db.one(
            f"SELECT count(*) AS count FROM jobs WHERE {predicate}", (cutoff,)
        )["count"]
    old = db.rows(
        f"SELECT id FROM jobs WHERE {predicate} ORDER BY finished_at LIMIT 100",
        (cutoff,),
    )
    removed = 0
    for row in old:
        with db.transaction():
            lock_job(row["id"])
            if not db.one(
                f"SELECT id FROM jobs WHERE id=? AND {predicate}", (row["id"], cutoff)
            ):
                continue
            if not retire_export(row["id"]):
                continue
            artifacts.delete_bytes(row["id"])
            artifacts.delete_for_job(row["id"])
            db.run("DELETE FROM events WHERE stream=?", (row["id"],))
            db.run("DELETE FROM jobs WHERE id=?", (row["id"],))
            removed += 1
    db.run("DELETE FROM events WHERE stream LIKE 'scan:%' AND ts < ?", (cutoff,))
    return removed


def load_result(job_id: str) -> dict:
    try:
        with storage.backend().local_copy(
            artifacts.resolve_key(job_id, "result.json")
        ) as path:
            return json.loads(open(path, encoding="utf-8").read())
    except FileNotFoundError as exc:
        raise not_found(
            "RESULT_NOT_FOUND", "No result available for this job."
        ) from exc
