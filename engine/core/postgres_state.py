"""Shared engine persistence with explicit schema provisioning and bounded connections."""

import hashlib
import threading
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass
from urllib.parse import urlsplit

from . import config

LOCK = 7238347001
_claim: ContextVar[tuple[str, str] | None] = ContextVar("engine_claim", default=None)
_local = threading.local()
_pool = None


class LeaseLost(RuntimeError):
    """The current worker no longer owns the execution attempt."""


@dataclass(frozen=True)
class WriteResult:
    rowcount: int


def enabled() -> bool:
    return bool(config.settings.state_database_url)


def provision(url: str) -> None:
    """Run explicitly on an isolated or approved database, never on HTTP startup."""
    import psycopg

    with psycopg.connect(url) as conn:
        conn.execute("select pg_advisory_xact_lock(%s)", (LOCK,))
        conn.execute("create schema if not exists coachxyz_engine")
        conn.execute("create table if not exists coachxyz_engine.runtime_migrations (name text primary key, checksum text not null)")
        for name, script, checksum in migration_files():
            prior = conn.execute("select checksum from coachxyz_engine.runtime_migrations where name=%s", (name,)).fetchone()
            if prior:
                if prior[0] != checksum:
                    raise RuntimeError(f"Engine state migration checksum mismatch: {name}")
                continue
            conn.execute(script, prepare=False)
            conn.execute("insert into coachxyz_engine.runtime_migrations values (%s,%s)", (name, checksum))


def migration_files():
    for path in sorted((config.ROOT / "migrations").glob("*.sql")):
        script = path.read_text(encoding="utf-8")
        yield path.name, script, hashlib.sha256(script.encode()).hexdigest()


def initialize() -> None:
    global _pool
    from psycopg.rows import dict_row
    from psycopg_pool import ConnectionPool

    if _pool is not None:
        return
    if config.settings.storage_backend not in ("s3", "blob") and config.settings.env != "test":
        raise RuntimeError("Shared engine state requires shared object storage (blob or s3)")
    host = urlsplit(config.settings.state_database_url).hostname or ""
    if host.endswith(".neon.tech") and "-pooler." in host:
        raise RuntimeError("ENGINE_STATE_DATABASE_URL requires the direct Neon endpoint; the engine manages its own connection pool")
    # psycopg connections always use the dedicated schema; no application DDL.
    pool = ConnectionPool(
        config.settings.state_database_url,
        min_size=1,
        max_size=config.settings.state_pool_size,
        timeout=10,
        kwargs={"autocommit": True, "row_factory": dict_row,
                "options": "-c search_path=coachxyz_engine -c statement_timeout=30000"},
        open=False,
    )
    pool.open(wait=True, timeout=30)
    try:
        with pool.connection() as conn:
            conn.execute("select attempt_token, lease_until from jobs limit 0")
            conn.execute("select token from execution_attempts limit 0")
            recorded = {row["name"]: row["checksum"] for row in conn.execute("select name, checksum from runtime_migrations").fetchall()}
            expected = {name: checksum for name, _, checksum in migration_files()}
            if recorded != expected:
                raise RuntimeError("Engine state migration ledger does not match this runtime")
    except BaseException:
        pool.close()
        raise
    _pool = pool


def close() -> None:
    global _pool
    pool, _pool = _pool, None
    if pool is not None:
        pool.close()


def claim_context(job_id: str, token: str):
    return _claim.set((job_id, token))


def reset_claim(token) -> None:
    _claim.reset(token)


def current_claim() -> tuple[str, str] | None:
    return _claim.get()


def _check_claim(conn) -> None:
    claim = current_claim()
    if claim is None:
        return
    row = conn.execute(
        "select id from jobs where id=%s and state='running' and attempt_token=%s "
        "and lease_until > extract(epoch from clock_timestamp())",
        claim,
    ).fetchone()
    if not row:
        raise LeaseLost("Engine execution lease lost")


@contextmanager
def connection():
    active = getattr(_local, "connection", None)
    if active is not None:
        yield active
    else:
        if _pool is None:
            raise RuntimeError("PostgreSQL execution state is not initialized")
        with _pool.connection() as conn:
            yield conn


@contextmanager
def transaction():
    if getattr(_local, "connection", None) is not None:
        yield
        return
    with connection() as conn, conn.transaction():
        conn.execute("select pg_advisory_xact_lock(%s)", (LOCK,))
        _check_claim(conn)
        _local.connection = conn
        try:
            yield
        finally:
            _local.connection = None


def check_claim() -> None:
    if current_claim() is not None:
        with connection() as conn:
            _check_claim(conn)


def query(sql: str, args: tuple = (), *, one=False):
    # All SQL strings are static application statements, never external input.
    statement = sql.replace("%", "%%").replace("?", "%s") if args else sql
    with connection() as conn, conn.execute(statement, args or None) as cursor:
        return cursor.fetchone() if one else cursor.fetchall()


def write(sql: str, args: tuple = (), *, returning=False):
    statement = sql.replace("%", "%%").replace("?", "%s") if args else sql
    with transaction(), connection() as conn, conn.execute(statement, args or None) as cursor:
        return cursor.fetchone() if returning else WriteResult(cursor.rowcount)


@contextmanager
def dispatch_lock():
    """Only one webhook dispatcher at a time; delivery remains at least once."""
    with connection() as conn:
        held = conn.execute("select pg_try_advisory_lock(%s) as held", (LOCK + 1,)).fetchone()["held"]
        try:
            yield held
        finally:
            if held:
                conn.execute("select pg_advisory_unlock(%s)", (LOCK + 1,))
