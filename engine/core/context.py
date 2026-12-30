"""Correlation identifiers for structured engine logs.

HTTP requests carry an ``x-request-id`` from the server (falling back to a
generated id); worker jobs run the engine job id. Both are stored in
contextvars so the JSON log formatter can attach them to every log line
without threading ids through every function signature.
"""

from __future__ import annotations

from contextvars import ContextVar, Token

_request_id: ContextVar[str | None] = ContextVar("engine_request_id", default=None)
_job_id: ContextVar[str | None] = ContextVar("engine_job_id", default=None)


def set_request_id(value: str | None) -> Token:
    return _request_id.set(value)


def reset_request_id(token: Token) -> None:
    _request_id.reset(token)


def current_request_id() -> str | None:
    return _request_id.get()


def set_job_id(value: str | None) -> Token:
    return _job_id.set(value)


def reset_job_id(token: Token) -> None:
    _job_id.reset(token)


def current_job_id() -> str | None:
    return _job_id.get()


def log_fields() -> dict[str, str]:
    """Correlation fields to merge into structured log records."""
    out: dict[str, str] = {}
    if (request_id := _request_id.get()) is not None:
        out["request_id"] = request_id
    if (job_id := _job_id.get()) is not None:
        out["job_id"] = job_id
    return out
