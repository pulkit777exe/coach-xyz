"""Resumable per-stage checkpoints for the analysis pipeline.

Expensive stages (tracking, judgement, matchup blocks) persist their outputs
under the content-addressed cache directory. Keys include the stage version
from ``stages.py`` so bumping a stage contract invalidates only that stage's
cached intermediates. A run records whether each stage hit or missed its
checkpoint in the provenance manifest.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass, field
from pathlib import Path

from . import stages


def digest(*parts: object) -> str:
    return hashlib.sha1("|".join(str(part) for part in parts).encode()).hexdigest()[:20]


@dataclass
class Checkpoints:
    """Cache directory handle plus per-run hit/miss evidence."""

    root: Path
    status: dict[str, str] = field(default_factory=dict)

    def key(self, stage: str, *parts: object) -> str:
        spec = stages.get(stage)
        version = spec.version if spec is not None else "0"
        return digest(stage, version, *parts)

    def path(self, stage: str, key: str, suffix: str) -> Path:
        return self.root / f"{stage}-{key}{suffix}"

    def record(self, stage: str, outcome: str) -> None:
        self.status[stage] = outcome

    def snapshot(self) -> dict[str, str]:
        return dict(self.status)
