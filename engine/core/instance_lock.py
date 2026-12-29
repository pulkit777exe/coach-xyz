"""Single-process lock for the engine's local SQLite execution state.

``engine.db`` is a local SQLite file plus local result/work directories. Two
engine processes sharing one ``DATA_DIR`` would race on job claiming, recovery
and artifact cleanup, so the engine takes an exclusive advisory lock on
``DATA_DIR/.engine.lock`` for the lifetime of the process. This is a hard guard
against accidental multi-replica starts; horizontal engine replicas require a
shared execution-state backend (see docs/adr/0002-durable-execution-and-engine-state.md).
"""

from __future__ import annotations

import os
from pathlib import Path

try:
    import fcntl
except ImportError:  # pragma: no cover - non-POSIX development hosts
    fcntl = None  # type: ignore[assignment]

_handle = None
_lock_path: Path | None = None


class InstanceLockError(RuntimeError):
    """Raised when another engine process already owns this data directory."""


def acquire(data_dir: Path) -> Path:
    """Take the exclusive non-blocking lock, or raise ``InstanceLockError``."""
    global _handle, _lock_path
    if _handle is not None:
        raise InstanceLockError("this process already holds an engine data-dir lock")
    data_dir.mkdir(parents=True, exist_ok=True)
    path = data_dir / ".engine.lock"
    handle = open(path, "a+", encoding="utf-8")  # noqa: SIM115
    if fcntl is not None:
        try:
            fcntl.flock(handle.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError as exc:
            handle.close()
            raise InstanceLockError(
                f"DATA_DIR {data_dir} is already owned by another engine process"
            ) from exc
    handle.seek(0)
    handle.truncate()
    handle.write(f"{os.getpid()}\n")
    handle.flush()
    _handle = handle
    _lock_path = path
    return path


def release() -> None:
    global _handle, _lock_path
    handle = _handle
    _handle = None
    _lock_path = None
    if handle is None:
        return
    try:
        if fcntl is not None:
            fcntl.flock(handle.fileno(), fcntl.LOCK_UN)
    finally:
        handle.close()


def held() -> bool:
    return _handle is not None
