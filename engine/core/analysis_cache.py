"""Best-effort cache publication and retention for analysis intermediates."""

import logging
import tempfile
import time
from collections.abc import Callable
from pathlib import Path

from . import config

log = logging.getLogger("engine.analysis_cache")


def write(path: Path, save: Callable[[Path], object]) -> None:
    if not config.settings.cache_max_bytes or not config.settings.cache_ttl_s:
        return
    temp_path = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=path.parent, prefix=".writing-", suffix=path.suffix, delete=False
        ) as handle:
            temp_path = Path(handle.name)
        save(temp_path)
        temp_path.replace(path)
    except OSError:
        log.warning("could not publish analysis cache: %s", path.name, exc_info=True)
    finally:
        if temp_path is not None:
            try:
                temp_path.unlink(missing_ok=True)
            except OSError:
                log.warning("could not remove temporary cache file", exc_info=True)


def prune(*, preview: bool = False) -> int:
    settings = config.settings
    cutoff = time.time() - settings.cache_ttl_s
    artifacts = []
    for path in (settings.data_dir / "cache").glob("*"):
        if not path.is_file():
            continue
        try:
            stat = path.stat()
        except FileNotFoundError:
            continue
        artifacts.append((stat.st_mtime, stat.st_size, path))
    kept_bytes = 0
    removed = 0
    for modified, size, path in sorted(
        artifacts, key=lambda item: item[0], reverse=True
    ):
        if modified > cutoff and path.name.startswith(".writing-"):
            continue
        if modified > cutoff and kept_bytes + size <= settings.cache_max_bytes:
            kept_bytes += size
            continue
        if preview:
            removed += 1
            continue
        try:
            path.unlink(missing_ok=True)
        except OSError:
            log.warning("could not evict analysis cache: %s", path.name, exc_info=True)
        else:
            removed += 1
    if removed and not preview:
        log.info("evicted %d analysis cache files", removed)
    return removed
