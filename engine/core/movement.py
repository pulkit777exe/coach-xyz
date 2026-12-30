"""Frame-space movement summaries.

The engine tracks one athlete in image coordinates. It does not calibrate a
court, track a ball, or know the camera pose, so this module deliberately
produces an occupancy map of where the athlete's body appeared in the camera
frame. It is not court position, distance covered, speed, or a shot chart.

Camera motion is estimated from whole-frame translation between sampled
frames. Phase 1 distinguishes a static camera from a panning one; only translation is
measured, zoom is not, and anything unjudgeable is reported as ``unknown``
rather than guessed (unknown means 'can't judge', not 'zoom').
"""

from __future__ import annotations

import math
from statistics import median
from typing import Protocol

import numpy as np


class _TrackLike(Protocol):
    """Structural view of ``track.Track`` (avoids a core import cycle)."""

    valid: np.ndarray
    lm: np.ndarray
    t: np.ndarray
    camera_motion: str | None
    width: int
    height: int

GRID_COLS = 24
GRID_ROWS = 14
MIN_VISIBILITY = 0.3

CAMERA_MIN_RESPONSE = 0.2
CAMERA_MIN_SAMPLES = 3
CAMERA_MOVE_FRACTION_PER_S = 0.03

_HIP = (23, 24)
_FOOT_PAIRS = ((27, 28), (29, 30), (31, 32))
_WRISTS = (15, 16)
_ANKLES = (27, 28)

# Sport-specific second view. These are pose landmarks (wrist/ankle), not the
# racket, bat, club, or ball; labels say so.
_FOCUS: dict[str, tuple[str, str, tuple[int, ...]]] = {
    "basketball": ("wrist", "Wrist path (release)", _WRISTS),
    "baseball": ("wrist", "Wrist path (swing)", _WRISTS),
    "cricket": ("wrist", "Wrist path (bat swing)", _WRISTS),
    "hockey": ("wrist", "Wrist path (shot)", _WRISTS),
    "tennis": ("wrist", "Wrist path (stroke)", _WRISTS),
    "football": ("ankle", "Ankle path (kick)", _ANKLES),
}


def _pair_midpoint(lm: np.ndarray, indices: tuple[int, ...]) -> np.ndarray | None:
    points = [
        lm[i, :2]
        for i in indices
        if np.isfinite(lm[i, 0])
        and np.isfinite(lm[i, 1])
        and lm[i, 3] >= MIN_VISIBILITY
    ]
    if not points:
        return None
    return np.mean(points, axis=0)


def _body_point(lm: np.ndarray) -> np.ndarray | None:
    """Hip/foot midpoint, using the most reliable foot landmarks available."""
    hip = _pair_midpoint(lm, _HIP)
    foot = None
    for pair in _FOOT_PAIRS:
        foot = _pair_midpoint(lm, pair)
        if foot is not None:
            break
    if hip is None:
        return foot
    if foot is None:
        return hip
    return (hip + foot) / 2


def _dominant_landmark(track: _TrackLike, indices: tuple[int, ...]) -> int | None:
    """Pick one stable landmark (the more visible side) for the whole clip."""
    valid = track.valid
    if not valid.any():
        return None
    best: int | None = None
    best_score = 0.0
    for index in indices:
        score = float(np.sum(track.lm[valid, index, 3] >= MIN_VISIBILITY))
        if score > best_score:
            best, best_score = index, score
    return best


def _add_to_grid(grid: np.ndarray, point: np.ndarray) -> bool:
    x, y = float(point[0]), float(point[1])
    if not (math.isfinite(x) and math.isfinite(y)):
        return False
    if not (0.0 <= x <= 1.0 and 0.0 <= y <= 1.0):
        return False
    col = min(GRID_COLS - 1, max(0, int(x * GRID_COLS)))
    row = min(GRID_ROWS - 1, max(0, int(y * GRID_ROWS)))
    grid[row, col] += 1
    return True


def _focus_map(track: _TrackLike, sport: str | None) -> dict | None:
    spec = _FOCUS.get((sport or "").lower())
    if spec is None:
        return None
    basis, label, indices = spec
    landmark = _dominant_landmark(track, indices)
    if landmark is None:
        return None
    grid = np.zeros((GRID_ROWS, GRID_COLS), dtype=np.int64)
    samples = 0
    for i in np.flatnonzero(track.valid):
        lm = track.lm[i]
        if not np.isfinite(lm[landmark, 0]) or not np.isfinite(lm[landmark, 1]):
            continue
        if lm[landmark, 3] < MIN_VISIBILITY:
            continue
        if _add_to_grid(grid, lm[landmark, :2]):
            samples += 1
    if not samples:
        return None
    return {
        "basis": basis,
        "label": label,
        "landmark": landmark,
        "grid": grid.tolist(),
        "samples": samples,
    }


def classify_camera_motion(samples: list[dict[str, float]]) -> str:
    """Classify camera translation from phase-correlation samples.

    ``dx``/``dy`` are fractions of the frame width; ``dt`` is seconds. Samples
    with a weak phase-correlation response are discarded. Fewer than three
    reliable samples means the camera cannot be judged, so the caller should
    label the map rather than suppress it.
    """
    reliable = [
        sample
        for sample in samples
        if math.isfinite(sample.get("response", 0.0))
        and sample["response"] >= CAMERA_MIN_RESPONSE
        and sample.get("dt", 0.0) > 0
        and math.isfinite(sample.get("dx", 0.0))
        and math.isfinite(sample.get("dy", 0.0))
    ]
    if len(reliable) < CAMERA_MIN_SAMPLES:
        return "unknown"
    speeds = [
        math.hypot(sample["dx"], sample["dy"]) / sample["dt"] for sample in reliable
    ]
    return "panning" if median(speeds) >= CAMERA_MOVE_FRACTION_PER_S else "static"


def build(
    track: _TrackLike,
    camera_motion: str | None = None,
    *,
    sport: str | None = None,
    action_id: str | None = None,
) -> dict | None:
    """Build the additive ``movement_map`` summary field.

    Returns ``None`` when no tracked frame has a usable hip/foot point, so old
    or empty analyses do not get a misleading blank grid.
    """
    grid = np.zeros((GRID_ROWS, GRID_COLS), dtype=np.int64)
    samples = 0
    times: list[float] = []
    for i in np.flatnonzero(track.valid):
        point = _body_point(track.lm[i])
        if point is None:
            continue
        if _add_to_grid(grid, point):
            samples += 1
            times.append(float(track.t[i]))

    if not samples:
        return None

    motion = camera_motion or getattr(track, "camera_motion", "unknown") or "unknown"
    note = (
        "Where the tracked athlete appeared in the camera frame. "
        "Not court position, distance covered, speed, or a shot chart."
    )
    if getattr(track, "camera_cuts", 0):
        note += " The clip changes camera shots, so the map is withheld."
    elif motion == "unknown":
        note += " Camera motion could not be measured."
    elif motion == "panning":
        note += " The camera moved during this clip, so the map is withheld."

    return {
        "scope": "image_frame",
        "basis": "hip_foot_midpoint",
        "sport": sport,
        "action_id": action_id or None,
        "grid": grid.tolist(),
        "cols": GRID_COLS,
        "rows": GRID_ROWS,
        "samples": samples,
        "coverage": round(samples / len(track.t), 3) if len(track.t) else 0.0,
        "time_range": [round(min(times), 2), round(max(times), 2)],
        "camera_motion": motion,
        "available": motion != "panning" and not getattr(track, "camera_cuts", 0),
        "aspect": round(track.width / track.height, 4) if track.height else None,
        "focus": _focus_map(track, sport),
        "note": note,
    }
