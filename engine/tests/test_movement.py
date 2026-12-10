import numpy as np
import pytest

from core import movement
from core.track import Track, clean


def _track(
    points: list[tuple[float, float]],
    *,
    width: int = 1000,
    height: int = 1000,
    rate: float = 10.0,
    camera_motion: str = "static",
) -> Track:
    t = np.arange(len(points), dtype=np.float32) / rate
    lm = np.full((len(points), 33, 4), 0.5, np.float32)
    lm[:, :, 3] = 1.0
    for i, (x, y) in enumerate(points):
        lm[i, 23, :2] = [x - 0.01, y]
        lm[i, 24, :2] = [x + 0.01, y]
        lm[i, 27, :2] = [x, y + 0.05]
        lm[i, 28, :2] = [x, y + 0.05]
    box = np.tile([0, 0, 10, 10.0], (len(points), 1))
    return Track(
        t,
        lm,
        box,
        np.ones(len(points), np.float32),
        width,
        height,
        rate,
        camera_motion=camera_motion,
    )


def test_movement_map_counts_hip_foot_midpoints():
    track = _track([(0.2, 0.5), (0.2, 0.5), (0.8, 0.5)])
    result = movement.build(track, "static")

    assert result is not None
    assert result["scope"] == "image_frame"
    assert result["basis"] == "hip_foot_midpoint"
    assert result["cols"] == movement.GRID_COLS
    assert result["rows"] == movement.GRID_ROWS
    assert result["samples"] == 3
    assert sum(sum(row) for row in result["grid"]) == 3
    assert result["coverage"] == 1.0
    assert result["time_range"] == [0.0, 0.2]
    assert result["camera_motion"] == "static"
    assert result["available"] is True


def test_movement_map_skips_points_outside_the_frame():
    track = _track([(1.4, 0.5), (0.5, 0.5)])
    result = movement.build(track, "static")

    assert result is not None
    assert result["samples"] == 1
    assert result["coverage"] == 0.5


def test_movement_map_is_none_without_usable_body_points():
    track = _track([(1.4, 0.5), (-0.2, 0.5)])
    assert movement.build(track, "static") is None


def test_movement_map_withholds_a_panning_camera():
    track = _track([(0.5, 0.5)])
    result = movement.build(track, "panning")

    assert result is not None
    assert result["camera_motion"] == "panning"
    assert result["available"] is False
    assert "withheld" in result["note"]


def test_movement_map_adds_a_sport_specific_focus_view():
    track = _track([(0.2, 0.5), (0.8, 0.5)])

    basketball = movement.build(
        track, "static", sport="basketball", action_id="free_throw"
    )
    assert basketball is not None
    assert basketball["sport"] == "basketball"
    assert basketball["action_id"] == "free_throw"
    focus = basketball["focus"]
    assert focus is not None
    assert focus["basis"] == "wrist"
    assert focus["label"] == "Wrist path (release)"
    assert focus["samples"] == 2
    assert sum(sum(row) for row in focus["grid"]) == 2

    football = movement.build(track, "static", sport="football")
    assert football is not None
    assert football["focus"]["basis"] == "ankle"
    assert football["focus"]["label"] == "Ankle path (kick)"

    generic = movement.build(track, "static", sport="generic")
    assert generic is not None
    assert generic["focus"] is None


@pytest.mark.parametrize(
    ("sport", "label"),
    [
        ("basketball", "Wrist path (release)"),
        ("baseball", "Wrist path (swing)"),
        ("cricket", "Wrist path (bat swing)"),
        ("hockey", "Wrist path (shot)"),
        ("tennis", "Wrist path (stroke)"),
        ("football", "Ankle path (kick)"),
    ],
)
def test_each_target_sport_gets_its_focus_label(sport: str, label: str):
    track = _track([(0.5, 0.5)])
    result = movement.build(track, "static", sport=sport)
    assert result is not None
    assert result["focus"] is not None
    assert result["focus"]["label"] == label


def test_movement_focus_uses_the_more_visible_side_consistently():
    track = _track([(0.5, 0.5), (0.5, 0.5)])
    track.lm[:, 15, 3] = 0.1
    track.lm[:, 16, 3] = 1.0
    track.lm[:, 15, :2] = [0.1, 0.1]
    track.lm[:, 16, :2] = [0.9, 0.9]

    result = movement.build(track, "static", sport="tennis")
    assert result is not None
    focus = result["focus"]
    assert focus is not None
    assert focus["landmark"] == 16
    assert sum(sum(row) for row in focus["grid"]) == 2
    # The left wrist's 0.1/0.1 cell must not appear in the focus map.
    assert (
        focus["grid"][int(0.1 * movement.GRID_ROWS)][int(0.1 * movement.GRID_COLS)] == 0
    )


def test_camera_motion_classification_is_conservative():
    static = [{"dt": 0.5, "dx": 0.001, "dy": 0.0, "response": 0.9} for _ in range(6)]
    panning = [{"dt": 0.5, "dx": 0.05, "dy": 0.0, "response": 0.9} for _ in range(6)]
    weak = [{"dt": 0.5, "dx": 0.5, "dy": 0.0, "response": 0.05} for _ in range(6)]

    assert movement.classify_camera_motion([]) == "unknown"
    assert movement.classify_camera_motion(static) == "static"
    assert movement.classify_camera_motion(panning) == "panning"
    assert movement.classify_camera_motion(weak) == "unknown"


def test_camera_motion_survives_clean_and_track_cache(tmp_path):
    track = _track([(0.5, 0.5)], camera_motion="panning")

    cleaned = clean(track)
    assert cleaned.camera_motion == "panning"

    path = tmp_path / "track.npz"
    cleaned.save(str(path))
    loaded = Track.load(str(path))
    assert loaded.camera_motion == "panning"
