"""Quality gates and abstention thresholds.

The engine prefers an explicit abstention (``quality.needs_review``/
``abstained`` plus an issue code) over emitting an unsupported conclusion.
The numeric thresholds are collected here so product behavior, tests and the
research evaluation harness refer to the same values. Calibrate them only with
independently annotated footage.
"""

from __future__ import annotations

# Tracking/pose quality below these values means the clip cannot support a
# technique conclusion.
MIN_TRACK_COVERAGE = 0.5
MIN_POSE_CONFIDENCE = 0.45

# Measurements need a minimum subject size in original pixels and enough
# measured coverage of the applicable criteria to produce a composite.
MIN_SUBJECT_HEIGHT_PX = 64
MIN_SCORING_CONFIDENCE = 0.5
MIN_MEASURED_COVERAGE = 0.65


def thresholds() -> dict[str, float | int]:
    """Serializable view embedded in result quality blocks."""
    return {
        "track_coverage": MIN_TRACK_COVERAGE,
        "pose_confidence": MIN_POSE_CONFIDENCE,
        "subject_height_px": MIN_SUBJECT_HEIGHT_PX,
        "scoring_confidence": MIN_SCORING_CONFIDENCE,
        "measured_coverage": MIN_MEASURED_COVERAGE,
    }
