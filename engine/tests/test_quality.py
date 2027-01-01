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


def test_camera_cut_resets_tracking_and_flags_quality(tmp_path):
    import cv2

    from core import people
    from core import track as track_mod

    path = str(tmp_path / "cut.mp4")
    w, h, fps = 240, 160, 10
    vw = cv2.VideoWriter(path, cv2.VideoWriter_fourcc(*"mp4v"), fps, (w, h))
    for i in range(fps * 3):
        if i < fps * 1.5:
            img = np.full((h, w, 3), (20, 20, 120), np.uint8)
        else:
            img = np.full((h, w, 3), (20, 220, 220), np.uint8)
        cv2.rectangle(img, (40, 20), (80, 120), (200, 200, 200), -1)
        vw.write(img)
    vw.release()

    class Det:
        def detect(self, frame, max_people=1):
            lm = np.full((33, 4), 0.5, np.float32)
            lm[:, 3] = 0.9
            return [lm]

        def close(self):
            pass

    person = people.Person(
        np.full((33, 4), 0.5, np.float32), np.array([40, 20, 80, 120], np.float32), 0.9
    )
    orig_find_people = people.find_people
    orig_signature = people.signature
    orig_similarity = people.similarity
    try:
        people.find_people = lambda detector, frame, max_people=8: [person]
        people.signature = lambda frame, box: np.ones(4, np.float32)
        people.similarity = lambda a, b: 0.95
        tr = track_mod.track_athlete(path, Det(), track_mod.Lock(None), rate=10)
    finally:
        people.find_people = orig_find_people
        people.signature = orig_signature
        people.similarity = orig_similarity

    assert tr.camera_cuts == 1
    assert tr.coverage > 0.8
    assert not [e for e in tr.identity_events if e.get("code") == "F02_IDENTITY_SWITCH"]

    cache = tmp_path / "track.npz"
    tr.save(str(cache))
    assert track_mod.Track.load(str(cache)).camera_cuts == 1
    assert track_mod.clean(tr).camera_cuts == 1

    tr.camera_cuts = 2
    out = result.build(
        "job-cut",
        {"angle": "side"},
        sports.load("basketball"),
        tr,
        Media(duration=2.0, fps=30.0, has_audio=False, codec="h264"),
        [],
        Judgement(source="rules", sport="basketball", verdicts={}),
        [],
        angle="side",
        angle_source="declared",
        failures_list=[],
    )
    assert "camera_cut_detected" in out["quality"]["issues"]
    assert out["quality"]["abstained"] is True
    assert out["athlete"]["camera_cuts"] == 2


def test_clean_preserves_shot_boundaries_and_does_not_invent_motion():
    from core import geometry, motion, movement
    from core.track import clean

    tr = _track(coverage=1.0, conf=0.9)
    tr.camera_cuts = 1
    tr.cut_indices = [10]
    tr.lm[:10, :, 0] = 0.2
    tr.lm[10:, :, 0] = 0.8
    tr.lm[9:11] = np.nan
    cleaned = clean(tr)
    assert not cleaned.valid[9:11].any()
    assert np.allclose(cleaned.lm[8, :, 0], 0.2)
    assert np.allclose(cleaned.lm[11, :, 0], 0.8)
    assert cleaned.cut_indices == [10]
    tr.lm[9] = tr.lm[8]
    tr.lm[10] = tr.lm[11]
    assert not motion.limb_speed(tr, geometry.L_WRIST).any()
    frame_map = movement.build(tr, "static")
    assert frame_map is not None and frame_map["available"] is False
    assert "changes camera shots" in frame_map["note"]


def test_smoothed_missing_pose_is_not_measurement_evidence():
    from core import motion, render
    from core.track import clean

    track = _track(coverage=1.0, conf=0.9)
    track.lm[5:7] = np.nan
    track.conf[5:7] = 0
    smoothed = clean(track)
    assert smoothed.valid[5:7].all()
    assert not smoothed.observed_mask[5:7].any()
    assert smoothed.coverage < 1.0
    assert render._pose_at(smoothed, float(smoothed.t[5])) is None
    assert motion.candidates(smoothed, sports.load("basketball")) == []


def test_body_detection_does_not_replace_the_pose_identity():
    from core.track import _body_box

    pose = np.array([20, 30, 50, 80])
    athlete = np.array([10, 10, 65, 130])
    other = np.array([120, 20, 160, 130])
    assert np.array_equal(_body_box([other, athlete], pose, athlete), athlete)
    assert _body_box([other], pose, athlete) is None
