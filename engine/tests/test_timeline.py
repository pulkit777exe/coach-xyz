"""Real timestamp and orientation qualification with temporary encoded clips."""

import subprocess

import cv2
import pytest

from core import timeline, video


def ffmpeg(*args):
    subprocess.run(["ffmpeg", "-y", "-v", "error", *args], check=True)


def sample_color(path, seconds):
    cap = cv2.VideoCapture(str(path))
    try:
        assert cap.set(cv2.CAP_PROP_POS_MSEC, seconds * 1000)
        ok, frame = cap.read()
        assert ok
        return frame.mean(axis=(0, 1))
    finally:
        cap.release()


def test_vfr_timestamp_transition_and_audio_survive_normalization(tmp_path):
    src = tmp_path / "variable.mp4"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "color=red:s=320x240:r=15:d=1",
        "-f",
        "lavfi",
        "-i",
        "color=blue:s=320x240:r=30:d=1",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=48000:cl=mono",
        "-filter_complex",
        "[0:v][1:v]concat=n=2:v=1:a=0[v]",
        "-map",
        "[v]",
        "-map",
        "2:a",
        "-t",
        "2",
        "-fps_mode",
        "vfr",
        "-c:v",
        "libx264",
        "-c:a",
        "aac",
        str(src),
    )
    sha = video.sha256_file(str(src))
    media = video.probe(str(src))
    assert timeline.needs_normalization(str(src), media)
    with timeline.canonical_source(str(src), media, sha) as (path, normalized):
        assert normalized.timeline_normalized and normalized.has_audio
        assert normalized.duration == pytest.approx(media.duration, abs=0.07)
        assert not timeline.needs_normalization(path, normalized)
        red, blue = sample_color(path, 0.8), sample_color(path, 1.2)
        assert red[2] > 200 and blue[0] > 200
        assert video.sha256_file(str(src)) == sha
        audio = video._ffprobe(path, stream="a:0")["streams"][0]
        assert float(audio["duration"]) == pytest.approx(normalized.duration, abs=0.08)
    # A second consumer uses the same normalized bytes, even when the scratch
    # copy has been removed.
    with timeline.canonical_source(str(src), media, sha) as (path, normalized):
        assert normalized.timeline_normalized
        assert sample_color(path, 1.2)[0] > 200


def test_rotation_is_baked_into_the_canonical_frame_geometry(tmp_path):
    src, rotated = tmp_path / "original.mp4", tmp_path / "rotated.mov"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x240:rate=25:duration=2",
        "-c:v",
        "libx264",
        str(src),
    )
    ffmpeg("-display_rotation", "90", "-i", str(src), "-c", "copy", str(rotated))
    media = video.probe(str(rotated))
    assert abs(media.rotation) == 90
    with timeline.canonical_source(
        str(rotated), media, video.sha256_file(str(rotated))
    ) as (path, normalized):
        assert normalized.timeline_normalized and not normalized.rotation
        cap = cv2.VideoCapture(path)
        assert (
            cap.get(cv2.CAP_PROP_FRAME_WIDTH),
            cap.get(cv2.CAP_PROP_FRAME_HEIGHT),
        ) == (240, 320)
        cap.release()
        assert normalized.duration == pytest.approx(2.0, abs=0.04)


def test_cfr_source_bypasses_reencoding(tmp_path):
    src = tmp_path / "cfr.mp4"
    ffmpeg(
        "-f",
        "lavfi",
        "-i",
        "testsrc2=size=320x240:rate=25:duration=2",
        "-c:v",
        "libx264",
        str(src),
    )
    media = video.probe(str(src))
    assert not timeline.needs_normalization(str(src), media)
    with timeline.canonical_source(str(src), media, video.sha256_file(str(src))) as (
        path,
        normalized,
    ):
        assert path == str(src)
        assert not normalized.timeline_normalized
