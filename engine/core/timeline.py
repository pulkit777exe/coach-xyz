"""Canonical source clock. Raw uploads remain immutable.

CFR sources pass through without an encode. Nonuniform presentation timestamps,
rotation and nonzero video starts are normalized once into a bounded local cache.
"""

from __future__ import annotations

import math
import os
import shutil
import subprocess
import tempfile
import time
from contextlib import contextmanager
from dataclasses import replace
from pathlib import Path

import numpy as np

from . import analysis_cache, config, video
from .errors import EngineError

VERSION = "2"


def needs_normalization(path: str, media: video.Media) -> bool:
    if media.codec not in ("h264", "vp8", "vp9", "av1"):
        return True
    if media.rotation or abs(media.start_time) > 0.002:
        return True
    if media.nominal_fps and abs(media.nominal_fps / media.fps - 1) > 0.01:
        return True
    # Check actual packet presentation times, including streams whose average
    # and nominal rates happen to agree. B-frames may arrive out of PTS order.
    try:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_packets",
                "-show_entries",
                "packet=pts_time",
                "-of",
                "csv=p=0",
                path,
            ],
            capture_output=True,
            text=True,
            check=True,
            timeout=60,
        )
        timestamps = sorted(
            float(line.split(",")[0])
            for line in result.stdout.splitlines()
            if line.strip() and line.split(",")[0] != "N/A"
        )
    except (OSError, ValueError, subprocess.SubprocessError):
        # Unknown timestamp mapping must not be treated as verified CFR.
        return True
    if len(timestamps) < 2:
        return False
    deltas = np.diff(timestamps)
    return bool(np.any(np.abs(deltas - 1 / media.fps) > max(0.002, 0.05 / media.fps)))


def _normalize(path: str, dest: Path, media: video.Media, cancelled) -> None:
    # Preserve ordinary high-speed footage. For irregular inputs the nominal
    # timebase may be an arbitrary 1/1000; use a bounded presentation cadence.
    fps = min(120.0, max(1.0, media.nominal_fps or media.fps))
    if media.nominal_fps and media.nominal_fps > 120:
        fps = min(120.0, max(1.0, media.fps))
    cmd = [
        "ffmpeg",
        "-y",
        "-v",
        "error",
        "-i",
        path,
        "-map",
        "0:v:0",
        "-map",
        "0:a:0?",
        "-vf",
        f"fps={fps:.6f}:start_time=0,scale=trunc(iw/2)*2:trunc(ih/2)*2",
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-threads",
        "2",
        "-crf",
        "19",
        "-pix_fmt",
        "yuv420p",
        "-metadata:s:v:0",
        "rotate=0",
    ]
    if media.has_audio:
        cmd += ["-af", "aresample=async=1:first_pts=0,apad", "-c:a", "aac", "-shortest"]
    cmd += ["-movflags", "+faststart", str(dest)]
    with tempfile.TemporaryFile() as error_log:
        process = subprocess.Popen(cmd, stdout=subprocess.DEVNULL, stderr=error_log)
        deadline = time.monotonic() + max(120, min(7200, media.duration * 6))
        try:
            while process.poll() is None:
                cancelled()
                if time.monotonic() >= deadline:
                    raise EngineError(
                        "VIDEO_DECODE_FAILED",
                        "Video timestamp normalization timed out.",
                    )
                try:
                    process.wait(timeout=1)
                except subprocess.TimeoutExpired:
                    continue
            if process.returncode:
                raise EngineError(
                    "VIDEO_DECODE_FAILED", "Could not normalize the video's timestamps."
                )
        finally:
            if process.poll() is None:
                process.kill()
                process.wait()


@contextmanager
def canonical_source(path: str, media: video.Media, sha: str, cancelled=lambda: None):
    """Yield a source with a uniform, zero-based presentation clock.

    Use a hard link to protect cached media against concurrent cache retention.
    The source hash always refers to the original uploaded bytes.
    """
    cache = config.settings.data_dir / "cache"
    cache.mkdir(parents=True, exist_ok=True)
    cached = cache / f"timeline-{VERSION}-{sha}.mp4"
    verified = cache / f"timeline-{VERSION}-{sha}.cfr"
    if verified.is_file():
        yield path, media
        return
    with tempfile.TemporaryDirectory(prefix="timeline-") as directory:
        output = Path(directory) / "canonical.mp4"
        hit = False
        try:
            os.link(cached, output)
            hit = True
        except OSError:
            pass
        if not hit and not needs_normalization(path, media):
            analysis_cache.write(verified, lambda temp: temp.write_text("cfr\n"))
            yield path, media
            return
        if not hit:
            _normalize(path, output, media, cancelled)
        canonical = video.probe(str(output))
        if not math.isfinite(canonical.duration) or canonical.rotation:
            raise EngineError(
                "VIDEO_DECODE_FAILED", "Normalized video has an invalid timeline."
            )
        if not hit and output.stat().st_size <= config.settings.cache_max_bytes:
            analysis_cache.write(cached, lambda temp: shutil.copyfile(output, temp))
        yield (
            str(output),
            replace(
                canonical, timeline_normalized=True, source_duration=media.duration
            ),
        )
