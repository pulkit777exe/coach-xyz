"""One SQLite file holds jobs, the event log and scan sessions.

Each thread gets its own connection (WAL mode), so the worker pool, the
webhook dispatcher and request handlers never share one.
"""

import json
import sqlite3
import threading
from contextlib import contextmanager
from typing import Any

from . import config, postgres_state

SCHEMA = """
CREATE TABLE IF NOT EXISTS jobs (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL,
    stage TEXT NOT NULL DEFAULT '',
    progress INTEGER NOT NULL DEFAULT 0,
    params TEXT NOT NULL,
    callback_url TEXT NOT NULL DEFAULT '',
    error TEXT,
    degraded TEXT NOT NULL DEFAULT '[]',
    cancel INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    created_at REAL NOT NULL,
    started_at REAL,
    finished_at REAL
);
CREATE INDEX IF NOT EXISTS jobs_source_key ON jobs(json_extract(params, '$.video_key'));
CREATE TABLE IF NOT EXISTS upload_intents (
    key TEXT PRIMARY KEY,
    max_bytes INTEGER NOT NULL,
    expires_at REAL NOT NULL
);
CREATE TABLE IF NOT EXISTS retired_uploads (
    key TEXT PRIMARY KEY
);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    stream TEXT NOT NULL,
    type TEXT NOT NULL,
    data TEXT NOT NULL,
    ts REAL NOT NULL,
    delivered INTEGER NOT NULL DEFAULT 0,
    attempts INTEGER NOT NULL DEFAULT 0,
    next_try REAL NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS events_stream ON events(stream, seq);
CREATE INDEX IF NOT EXISTS events_pending ON events(delivered, next_try);
CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    created_at REAL NOT NULL,
    data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS job_artifacts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id TEXT NOT NULL,
    name TEXT NOT NULL,
    kind TEXT NOT NULL,
    storage_key TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    created_at REAL NOT NULL,
    UNIQUE(job_id, name)
);
CREATE INDEX IF NOT EXISTS job_artifacts_job_id ON job_artifacts(job_id);
"""

_local = threading.local()


def _path() -> str:
    config.settings.data_dir.mkdir(parents=True, exist_ok=True)
    return str(config.settings.data_dir / "engine.db")


def conn() -> sqlite3.Connection:
    pool: dict[str, sqlite3.Connection] = getattr(_local, "pool", None) or {}
    _local.pool = pool
    path = _path()
    c = pool.get(path)
    if c is None:
        c = sqlite3.connect(path, timeout=10, isolation_level=None)
        c.row_factory = sqlite3.Row
        c.execute("PRAGMA journal_mode=WAL")
        c.execute("PRAGMA synchronous=NORMAL")
        c.executescript(SCHEMA)
        pool[path] = c
    return c


def initialize() -> None:
    if postgres_state.enabled():
        postgres_state.initialize()
    else:
        conn()


def run(sql: str, args: tuple = ()):
    if postgres_state.enabled():
        return postgres_state.write(sql, args)
    return conn().execute(sql, args)


def insert_returning(sql: str, args: tuple = ()) -> dict:
    if postgres_state.enabled():
        return postgres_state.write(sql, args, returning=True)
    return dict(conn().execute(sql, args).fetchone())


def one(sql: str, args: tuple = ()) -> dict[str, Any] | None:
    if postgres_state.enabled():
        return postgres_state.query(sql, args, one=True)
    row = conn().execute(sql, args).fetchone()
    return dict(row) if row else None


def rows(sql: str, args: tuple = ()) -> list[dict[str, Any]]:
    if postgres_state.enabled():
        return postgres_state.query(sql, args)
    return [dict(r) for r in conn().execute(sql, args).fetchall()]


def dumps(value: Any) -> str:
    return json.dumps(value, separators=(",", ":"), default=str)


@contextmanager
def transaction():
    """Make several statements visible to other connections all at once."""
    if postgres_state.enabled():
        with postgres_state.transaction():
            yield
        return
    c = conn()
    c.execute("BEGIN IMMEDIATE")
    try:
        yield
    except BaseException:
        c.execute("ROLLBACK")
        raise
    c.execute("COMMIT")
