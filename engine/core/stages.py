"""Versioned engine stage contracts.

The pipeline reports progress per stage and caches intermediates keyed by the
pipeline version. Keeping each stage's identity, progress window and version in
one table makes stage contracts explicit: changing a stage's behavior should
bump its version (and therefore the pipeline contract hash recorded in the
provenance manifest).
"""

from __future__ import annotations

import hashlib
import json
from dataclasses import asdict, dataclass


@dataclass(frozen=True)
class StageSpec:
    name: str
    version: str
    start: int
    end: int
    produces: tuple[str, ...]


STAGES: tuple[StageSpec, ...] = (
    StageSpec("prepare", "1", 0, 4, ("media", "sha256")),
    StageSpec("track", "3", 4, 52, ("track",)),
    StageSpec("candidates", "3", 52, 55, ("candidates", "measurements")),
    StageSpec("judge", "2", 55, 75, ("judgement",)),
    StageSpec("result", "3", 75, 80, ("result", "exports", "overlay")),
    StageSpec("render", "2", 80, 96, ("video", "thumbnails")),
)

_BY_NAME = {stage.name: stage for stage in STAGES}


def get(name: str) -> StageSpec | None:
    return _BY_NAME.get(name)


def versions() -> dict[str, str]:
    return {stage.name: stage.version for stage in STAGES}


def contract() -> dict:
    payload = [asdict(stage) for stage in STAGES]
    digest = hashlib.sha256(
        json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()
    return {
        "stages": payload,
        "versions": versions(),
        "hash": digest,
    }
