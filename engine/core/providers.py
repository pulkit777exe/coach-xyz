"""Provider interfaces at the engine boundaries.

The pipeline talks to three external providers: a vision-language model, a
pose detector, and an object store. Defining structural protocols here keeps
stage code honest about the seam and makes fake providers in tests and future
vendor swaps obvious, without adding an inversion-of-control framework.
"""

from __future__ import annotations

from collections.abc import Iterator
from contextlib import AbstractContextManager
from typing import Protocol, runtime_checkable

import numpy as np


@runtime_checkable
class LLMProvider(Protocol):
    """Structured and streaming text generation from a model provider."""

    def structured(
        self, contents, schema, system: str | None = None, video: bool = False
    ): ...

    def text(
        self, prompt: str, system: str | None = None, temperature: float = 0.4
    ) -> str: ...

    def stream(self, prompt: str, system: str | None = None) -> Iterator[str]: ...

    def video_part(self, path: str, fps: float): ...

    def drop_file(self, name: str | None) -> None: ...


@runtime_checkable
class PoseDetector(Protocol):
    """Per-frame pose landmark detection with optional resource cleanup."""

    def detect(self, bgr: np.ndarray, max_people: int = 1) -> list[np.ndarray]: ...

    def close(self) -> None: ...


@runtime_checkable
class ObjectStore(Protocol):
    """Content-addressed object storage backend (local disk, Vercel Blob or S3-compatible)."""

    name: str

    def put(self, key: str, src: str) -> None: ...

    def exists(self, key: str) -> bool: ...

    def size(self, key: str) -> int: ...

    def delete(self, key: str) -> None: ...

    def delete_prefix(self, prefix: str) -> None: ...

    def local_copy(self, key: str) -> AbstractContextManager[str]: ...

    def serve(self, key: str, expires_in: int = 3600) -> tuple[str, str]: ...

    def upload_slot(self, key: str, mime: str, max_bytes: int) -> dict: ...
