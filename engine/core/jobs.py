"""Jobs: queued -> running -> completed | failed | cancelled.

State lives in SQLite, so a restart picks up where it left off. Every change
is announced as an event (see events.py); the server never has to poll.
"""

import json
import logging
import shutil
import time
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor

from . import artifacts, config, context, db, events, storage
from .errors import Cancelled, EngineError, not_found

log = logging.getLogger("engine.jobs")
_pool: ThreadPoolExecutor | None = None
ACTIVE = ("queued", "running")


def pool() -> ThreadPoolExecutor:
    global _pool
    if _pool is None:
        _pool = ThreadPoolExecutor(
            max_workers=config.settings.workers, thread_name_prefix="job"
        )
    return _pool


def shutdown() -> None:
    global _pool
    if _pool is not None:
        _pool.shutdown(wait=False, cancel_futures=True)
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


def create(
    job_id: str, params: dict | Callable[[], dict], callback_url: str = ""
) -> dict:
    """Idempotent: creating an existing id returns the existing job."""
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
    pool().submit(_run, job_id)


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
    row = db.one("SELECT cancel FROM jobs WHERE id=?", (job_id,))
    return bool(row and row["cancel"])


def cancel(job_id: str, reserve_missing: bool = False) -> dict:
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


def _finish(
    job_id: str,
    state: str,
    error: dict | None = None,
    event: tuple[str, dict] | None = None,
) -> None:
    """Set the final state and announce it in one transaction, so a reader never sees one without the other."""
    with db.transaction():
        if is_cancelled(job_id):
            state, error, event = "cancelled", None, ("job.cancelled", {})
        db.run(
            "UPDATE jobs SET state=?, error=?, finished_at=? WHERE id=?",
            (state, db.dumps(error) if error else None, time.time(), job_id),
        )
        if event:
            events.emit(job_id, *event)


def _run(job_id: str) -> None:
    job_token = context.set_job_id(job_id)
    try:
        _run_claimed(job_id)
    finally:
        context.reset_job_id(job_token)


def _run_claimed(job_id: str) -> None:
    from . import pipeline

    job = get(job_id)
    if not job or job["state"] != "queued":
        return
    started = time.time()
    claimed = db.run(
        "UPDATE jobs SET state='running', started_at=?, attempts=attempts+1 "
        "WHERE id=? AND state='queued' AND cancel=0",
        (started, job_id),
    ).rowcount
    if not claimed:
        return
    events.emit(job_id, "job.started", {"attempt": job["attempts"] + 1})
    try:
        headline = pipeline.run(job_id, job["params"])
        db.run("UPDATE jobs SET progress=100 WHERE id=?", (job_id,))
        done = {
            "duration_ms": int((time.time() - started) * 1000),
            "degraded": get(job_id)["degraded"],
            "summary": headline,
        }
        _finish(job_id, "completed", event=("job.completed", done))
    except Cancelled:
        _finish(job_id, "cancelled", event=("job.cancelled", {}))
    except EngineError as exc:
        log.warning("job %s failed: %s %s", job_id, exc.code, exc.message)
        _finish(job_id, "failed", exc.to_dict(), ("job.failed", exc.to_dict()))
    except Exception:
        log.exception("job %s crashed", job_id)
        err = EngineError(
            "INTERNAL_ERROR", "Unexpected analysis error.", retryable=True, status=500
        ).to_dict()
        _finish(job_id, "failed", err, ("job.failed", err))
    finally:
        shutil.rmtree(config.settings.data_dir / "work" / job_id, ignore_errors=True)
        if is_cancelled(job_id):
            try:
                storage.backend().delete_prefix(f"results/{job_id}/")
                artifacts.delete_for_job(job_id)
            except Exception:
                log.exception("failed to remove cancelled job artifacts: %s", job_id)


def recover() -> int:
    """Re-queue jobs a previous process left unfinished."""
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
    store = storage.backend()
    old = db.rows(
        f"SELECT id FROM jobs WHERE {predicate} ORDER BY finished_at LIMIT 100",
        (cutoff,),
    )
    removed = 0
    for row in old:
        with db.transaction():
            if not db.one(
                f"SELECT id FROM jobs WHERE id=? AND {predicate}", (row["id"], cutoff)
            ):
                continue
            store.delete_prefix(f"results/{row['id']}/")
            artifacts.delete_for_job(row["id"])
            db.run("DELETE FROM events WHERE stream=?", (row["id"],))
            db.run("DELETE FROM jobs WHERE id=?", (row["id"],))
            removed += 1
    db.run("DELETE FROM events WHERE stream LIKE 'scan:%' AND ts < ?", (cutoff,))
    return removed


def load_result(job_id: str) -> dict:
    try:
        with storage.backend().local_copy(
            storage.result_key(job_id, "result.json")
        ) as path:
            return json.loads(open(path, encoding="utf-8").read())
    except FileNotFoundError as exc:
        raise not_found(
            "RESULT_NOT_FOUND", "No result available for this job."
        ) from exc
