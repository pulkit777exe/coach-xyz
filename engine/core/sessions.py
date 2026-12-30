"""A session groups the uploads (camera angles) scanned for one analysis.

Sessions live in the database, so a restart no longer loses them.
"""

import json
import logging
import re
import time
import uuid

from . import config, db, postgres_state, storage
from .errors import EngineError

PRIMARY = "primary"
log = logging.getLogger("engine.sessions")


def angle_label(value) -> str:
    if not isinstance(value, str):
        return PRIMARY
    return re.sub(r"[^a-z0-9_-]", "", value.strip().lower())[:32] or PRIMARY


def new_token() -> str:
    return uuid.uuid4().hex


def get(token: str | None) -> dict | None:
    if not token:
        return None
    row = db.one("SELECT data, created_at FROM sessions WHERE token=?", (token,))
    if not row or time.time() - row["created_at"] > config.settings.session_ttl_s:
        return None
    return json.loads(row["data"])


def save(token: str, data: dict) -> None:
    db.run(
        "INSERT INTO sessions(token, created_at, data) VALUES (?,?,?) "
        "ON CONFLICT(token) DO UPDATE SET data=excluded.data",
        (token, time.time(), db.dumps(data)),
    )


def _retire(key: str) -> None:
    db.run("INSERT INTO retired_uploads(key) VALUES (?) ON CONFLICT(key) DO NOTHING", (key,))


def add_angle(token: str, angle: str, entry: dict) -> str | None:
    """Store a scanned angle and retire any replaced upload for later cleanup."""
    key = entry["video_key"]
    with db.transaction():
        if db.one("SELECT key FROM retired_uploads WHERE key=?", (key,)):
            raise EngineError(
                "SESSION_EXPIRED",
                "This upload expired. Please upload the video again.",
                status=409,
            )
        row = db.one("SELECT data, created_at FROM sessions WHERE token=?", (token,))
        data = json.loads(row["data"]) if row else {"angles": {}}
        if row and time.time() - row["created_at"] > config.settings.session_ttl_s:
            for old in data["angles"].values():
                if old["video_key"] != key:
                    _retire(old["video_key"])
            data = {"angles": {}}
        previous = data["angles"].get(angle, {}).get("video_key")
        if previous and previous != key:
            _retire(previous)
        else:
            previous = None
        data["angles"][angle] = entry
        save(token, data)
    return previous


def angle(token: str, label: str) -> tuple[str, dict] | None:
    """The requested angle, falling back to primary, then to whatever exists."""
    data = get(token)
    if not data or not data["angles"]:
        return None
    angles = data["angles"]
    for candidate in (label, PRIMARY):
        if candidate in angles:
            return candidate, angles[candidate]
    first = next(iter(angles))
    return first, angles[first]


def labels(token: str) -> list[str]:
    data = get(token)
    return list(data["angles"]) if data else []


def expire(*, preview: bool = False) -> int:
    """Retire scan uploads after their session expires."""
    cutoff = time.time() - config.settings.session_ttl_s
    if preview:
        return db.one(
            "SELECT count(*) AS count FROM sessions WHERE created_at < ?", (cutoff,)
        )["count"]
    with db.transaction():
        old = db.rows("SELECT data FROM sessions WHERE created_at < ?", (cutoff,))
        for row in old:
            for entry in json.loads(row["data"]).get("angles", {}).values():
                _retire(entry["video_key"])
        db.run("DELETE FROM sessions WHERE created_at < ?", (cutoff,))
    return len(old)


def purge_uploads(*, preview: bool = False) -> int:
    """Delete retired uploads after the last analysis reference is gone."""
    source = "params::jsonb ->> 'video_key'" if postgres_state.enabled() else "json_extract(params, '$.video_key')"
    candidates = db.rows(
        "SELECT key FROM retired_uploads WHERE NOT EXISTS ("
        f"SELECT 1 FROM jobs WHERE {source} = retired_uploads.key"
        ") ORDER BY key LIMIT 100"
    )
    if preview:
        return len(candidates)
    store = storage.backend()
    removed = 0
    # Session registration rejects retired keys. A re-run can only acquire a
    # reference while the original job still holds one.
    for row in candidates:
        key = row["key"]
        try:
            with db.transaction():
                if not db.one(
                    "SELECT key FROM retired_uploads WHERE key=? AND NOT EXISTS ("
                    f"SELECT 1 FROM jobs WHERE {source} = retired_uploads.key)", (key,)
                ):
                    continue
                store.delete(key)
                db.run("DELETE FROM retired_uploads WHERE key=?", (key,))
                removed += 1
        except Exception:
            log.exception("could not delete retired upload")
    return removed


def purge_upload_intents(*, preview: bool = False) -> int:
    """Retire expired presigned objects, preserving every session/job reference."""
    # The upload URL expires first. A grace period lets an in-flight scan
    # complete and publish its SQLite session before reconciliation.
    cutoff = time.time() - 3600
    candidates = db.rows(
        "SELECT key FROM upload_intents WHERE expires_at < ? ORDER BY expires_at LIMIT 100",
        (cutoff,),
    )
    if preview:
        return len(candidates)
    store = storage.backend()
    removed = 0
    for row in candidates:
        key = row["key"]
        try:
            with db.transaction():
                statement = (
                    "SELECT 1 FROM sessions, jsonb_each(data::jsonb -> 'angles') AS angle "
                    "WHERE angle.value ->> 'video_key' = ? "
                    "UNION ALL SELECT 1 FROM jobs WHERE params::jsonb ->> 'video_key' = ? LIMIT 1"
                    if postgres_state.enabled() else
                    "SELECT 1 FROM sessions, json_each(sessions.data, '$.angles') AS angle "
                    "WHERE json_extract(angle.value, '$.video_key') = ? "
                    "UNION ALL SELECT 1 FROM jobs WHERE json_extract(params, '$.video_key') = ? LIMIT 1"
                )
                referenced = db.one(statement, (key, key))
                if not referenced:
                    store.delete(key)
                db.run("DELETE FROM upload_intents WHERE key=?", (key,))
                removed += 1
        except Exception:
            log.exception("could not reconcile expired upload intent")
    return removed
