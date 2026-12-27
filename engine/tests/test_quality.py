"""Quality gate thresholds and abstention flags."""

from __future__ import annotations

import numpy as np

from core import quality, result, sports
from core.judge import Judgement
from core.track import Track
from core.video import Media


def _track(coverage: float, conf: float) -> Track:
    n = 20
    t = np.linspace(0, 2, n)
    lm = np.zeros((n, 33, 4), np.float32)
    lm[:, :, :2] = 0.5
    lm[:, :, 3] = conf
    visible = max(0, min(n, round(n * coverage)))
    lm[visible:, :, :] = np.nan
    box = np.tile([100, 50, 200, 300], (n, 1)).astype(np.float32)
    confs = np.full(n, conf, np.float32)
    return Track(t=t, lm=lm, box=box, conf=confs, width=640, height=360, rate=10.0)


def test_thresholds_are_centralized_and_serializable():
    values = quality.thresholds()
    assert values["track_coverage"] == quality.MIN_TRACK_COVERAGE
    assert values["pose_confidence"] == quality.MIN_POSE_CONFIDENCE
    assert values["subject_height_px"] == quality.MIN_SUBJECT_HEIGHT_PX
    assert values["measured_coverage"] == quality.MIN_MEASURED_COVERAGE


def test_low_coverage_and_confidence_abstain_with_threshold_context():
    out = result.build(
        "job-q",
        {"angle": "side"},
        sports.load("basketball"),
        _track(coverage=0.1, conf=0.1),
        Media(duration=2.0, fps=30.0, has_audio=False, codec="h264"),
        [],
        Judgement(source="rules", sport="basketball", verdicts={}),
        [],
        angle="side",
        angle_source="declared",
        failures_list=[],
    )
    assert out["quality"]["abstained"] is True
    assert "low_track_coverage" in out["quality"]["issues"]
    assert "low_pose_confidence" in out["quality"]["issues"]
    assert out["quality"]["thresholds"]["track_coverage"] == quality.MIN_TRACK_COVERAGE
    fail_codes = {
        failure["detail"].get("minimum_coverage") for failure in out["failures"]
    }
    assert quality.MIN_TRACK_COVERAGE in fail_codes
    min_confs = {
        failure["detail"].get("minimum_confidence") for failure in out["failures"]
    }
    assert quality.MIN_POSE_CONFIDENCE in min_confs


def test_good_track_does_not_abstain_for_tracking_quality():
    out = result.build(
        "job-ok",
        {"angle": "side"},
        sports.load("basketball"),
        _track(coverage=0.9, conf=0.9),
        Media(duration=2.0, fps=30.0, has_audio=False, codec="h264"),
        [],
        Judgement(source="rules", sport="basketball", verdicts={}),
        [],
        angle="side",
        angle_source="declared",
        failures_list=[],
    )
    assert "low_track_coverage" not in out["quality"]["issues"]
    assert "low_pose_confidence" not in out["quality"]["issues"]
    # An empty clip still abstains because no events were found.
    assert "no_events" in out["quality"]["issues"]
    assert out["quality"]["abstained"] is True
