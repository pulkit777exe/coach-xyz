"""Artifact registry, content checksums and reconciliation for job outputs.

Every published result file is recorded with its storage key, size and SHA-256
so operators can detect missing or corrupt media after restarts, retention
sweeps or storage incidents. The registry lives in the engine's state database
next to jobs/events; the bytes stay in the configured object storage.
"""

from __future__ import annotations

import logging
import time
from pathlib import Path

from . import db, events, postgres_state, provenance, storage

log = logging.getLogger("engine.artifacts")
TERMINAL_STATES = ("completed", "failed", "cancelled")


def publish(job_id: str, store, name: str, path: str, kind: str) -> dict:
    """Store an artifact, record its checksum/size and emit ``artifact.ready``."""
    local = Path(path)
    size = local.stat().st_size
    digest = provenance.sha256_file(local)
    claim = postgres_state.current_claim()
    key = f"engine-attempts/{claim[1]}/{name}" if claim else storage.result_key(job_id, name)
    postgres_state.check_claim()
    store.put(key, path)
    now = time.time()
    db.run(
        "INSERT INTO job_artifacts(job_id, name, kind, storage_key, size_bytes, sha256, created_at) "
        "VALUES (?,?,?,?,?,?,?) "
        "ON CONFLICT(job_id, name) DO UPDATE SET "
        "kind=excluded.kind, storage_key=excluded.storage_key, "
        "size_bytes=excluded.size_bytes, sha256=excluded.sha256, created_at=excluded.created_at",
        (job_id, name, kind, key, size, digest, now),
    )
    record = {
        "job_id": job_id,
        "name": name,
        "kind": kind,
        "key": key,
        "size_bytes": size,
        "sha256": digest,
        "created_at": now,
    }
    events.emit(
        job_id,
        "artifact.ready",
        {"name": name, "kind": kind, "key": key, "size_bytes": size, "sha256": digest},
    )
    return record


def resolve_key(job_id: str, name: str) -> str:
    if postgres_state.enabled():
        row = db.one("SELECT storage_key FROM job_artifacts WHERE job_id=? AND name=?", (job_id, name))
        if row:
            return row["storage_key"]
        job = db.one("SELECT attempt_token FROM jobs WHERE id=?", (job_id,))
        if job and job["attempt_token"]:
            raise FileNotFoundError(name)
    return storage.result_key(job_id, name)


def exists(job_id: str, name: str) -> bool:
    try:
        return storage.backend().exists(resolve_key(job_id, name))
    except FileNotFoundError:
        return False


def delete_bytes(job_id: str) -> None:
    store = storage.backend()
    if postgres_state.enabled():
        # Include superseded attempts and imported legacy bytes. Keep the attempt
        # records for the retention sweep in case a stale upload finishes late.
        attempts = db.rows("SELECT token FROM execution_attempts WHERE job_id=?", (job_id,))
        for attempt in attempts:
            store.delete_prefix(f"engine-attempts/{attempt['token']}/")
    store.delete_prefix(f"results/{job_id}/")


def purge_attempts(*, preview=False) -> int:
    if not postgres_state.enabled():
        return 0
    from . import config

    cutoff = time.time() - config.settings.result_ttl_s
    rows = db.rows("SELECT a.token FROM execution_attempts a LEFT JOIN jobs j ON j.attempt_token=a.token WHERE a.finished_at < ? AND (j.id IS NULL OR j.state='cancelled') ORDER BY a.finished_at LIMIT 100", (cutoff,))
    if preview:
        return len(rows)
    removed = 0
    for row in rows:
        storage.backend().delete_prefix(f"engine-attempts/{row['token']}/")
        db.run("DELETE FROM execution_attempts WHERE token=?", (row["token"],))
        removed += 1
    return removed


def list_for_job(job_id: str) -> list[dict]:
    return db.rows(
        "SELECT job_id, name, kind, storage_key AS key, size_bytes, sha256, created_at "
        "FROM job_artifacts WHERE job_id=? ORDER BY name",
        (job_id,),
    )


def delete_for_job(job_id: str) -> None:
    db.run("DELETE FROM job_artifacts WHERE job_id=?", (job_id,))


def _check_artifact(row: dict, store, *, check_checksum: bool = True) -> dict:
    key = row.get("storage_key") or row.get("key")
    try:
        size = store.size(key)
        if size != int(row["size_bytes"]):
            return {**row, "status": "corrupt", "actual_size_bytes": size}
        if check_checksum:
            with store.local_copy(key) as path:
                size = Path(path).stat().st_size
                digest = provenance.sha256_file(path)
            if size != int(row["size_bytes"]) or digest != row["sha256"]:
                return {**row, "status": "corrupt", "actual_size_bytes": size, "actual_sha256": digest}
    except FileNotFoundError:
        return {**row, "status": "missing"}
    except Exception:
        log.exception("artifact verification failed: %s", key)
        return {**row, "status": "error"}
    return {**row, "status": "ok"}


def verify(job_id: str, *, check_checksum: bool = True) -> dict:
    """Verify every registered artifact for a job against object storage."""
    store = storage.backend()
    results = [
        _check_artifact(row, store, check_checksum=check_checksum)
        for row in list_for_job(job_id)
    ]
    counts = {"total": len(results)}
    for status in ("ok", "missing", "corrupt", "error"):
        counts[status] = sum(1 for item in results if item["status"] == status)
    counts["ok"] = counts["ok"] == counts["total"]
    return {"job_id": job_id, "counts": counts, "artifacts": results}


def reconcile(*, preview: bool = False, limit: int = 100, after_id: int = 0) -> dict:
    """Check artifacts of terminal jobs and prune broken registry rows.

    Storage bytes are never deleted here; reconciliation only removes registry
    entries that no longer match object storage so callers stop advertising
    missing files. In preview mode nothing is written.
    """
    rows = db.rows(
        "SELECT a.id, a.job_id, a.name, a.kind, a.storage_key, a.size_bytes, a.sha256, a.created_at "
        "FROM job_artifacts a JOIN jobs j ON j.id = a.job_id "
        "WHERE j.state IN ('completed','failed','cancelled') AND a.id > ? "
        "ORDER BY a.id LIMIT ?",
        (max(0, int(after_id)), max(1, int(limit))),
    )
    store = storage.backend()
    checked = 0
    broken = 0
    removed = 0
    errors = 0
    for row in rows:
        checked += 1
        result = _check_artifact(row, store, check_checksum=True)
        if result["status"] == "ok":
            continue
        if result["status"] == "error":
            errors += 1
            continue
        broken += 1
        if preview:
            continue
        with db.transaction():
            deleted = db.run(
                "DELETE FROM job_artifacts WHERE id=? AND sha256=? AND created_at=? "
                "AND EXISTS (SELECT 1 FROM jobs WHERE id=job_artifacts.job_id "
                "AND state IN ('completed','failed','cancelled'))",
                (row["id"], row["sha256"], row["created_at"]),
            )
            if not deleted.rowcount:
                continue
            events.emit(
                row["job_id"],
                "artifact.missing",
                {"name": row["name"], "key": row["storage_key"], "status": result["status"]},
            )
        removed += 1
        log.warning(
            "reconcile removed %s artifact %s (%s)",
            row["job_id"],
            row["name"],
            result["status"],
        )
    next_after_id = int(rows[-1]["id"]) if len(rows) >= max(1, int(limit)) else 0
    return {"checked": checked, "broken": broken, "removed": removed, "errors": errors,
            "preview": preview, "next_after_id": next_after_id}
