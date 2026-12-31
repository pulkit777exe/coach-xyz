"""Offline evaluation harness and abstention reporting."""

from __future__ import annotations

import json

import pytest

from core import quality
from evaluation import harness, protocol


def _result() -> dict:
    return {
        "events": [
            {
                "t": 1.0,
                "event_state": "confirmed",
                "duration_s": 2.0,
                "measurements": [
                    {
                        "criterion_id": "BB04",
                        "source": "vlm",
                        "state": "valid",
                        "value": None,
                        "qualitative_rating": "functional",
                    }
                ],
            }
        ],
        "quality": {
            "issues": ["low_track_coverage"],
            "needs_review": True,
            "thresholds": quality.thresholds(),
        },
        "needs_review": True,
        "provenance": {
            "manifest": {
                "application": {"git_commit": "abc123"},
                "sport_pack": {"name": "basketball", "sha256": "pack000"},
                "models": {
                    "pose": {"sha256": "pose000"},
                    "vlm": {"model_used": "model-a"},
                },
                "prompt": {"hash": "prompt000", "version": "v1"},
                "video": {"sha256": "video111"},
                "camera": {"angle": "side", "angle_source": "declared"},
                "environment": {"python": "3.12"},
            }
        },
    }


def _annotations() -> dict:
    return {
        "version": 1,
        "windows": [
            {
                "clip_id": "clip-1",
                "start_s": 0.5,
                "end_s": 3.0,
                "event_confirmed": True,
                "ratings": {"BB04": "functional", "BB05": "unable_to_assess"},
                "phase_boundaries": {"preparation": [0.0, 1.0]},
            },
            {
                "clip_id": "clip-2",
                "start_s": 1.0,
                "end_s": 2.0,
                "event_confirmed": False,
                "ratings": {},
            },
        ],
    }


def test_load_annotations_validates_shape_and_ratings():
    windows = harness.load_annotations(_annotations())
    assert len(windows) == 2
    assert windows[0].phase_boundaries == {"preparation": (0.0, 1.0)}
    with pytest.raises(ValueError):
        harness.load_annotations({"version": 2, "windows": []})
    with pytest.raises(ValueError):
        harness.load_annotations({"windows": [{"clip_id": "c", "start_s": 1, "end_s": 1}]})
    bad = _annotations()
    bad["windows"][0]["ratings"]["BB04"] = "excellent"
    with pytest.raises(ValueError):
        harness.load_annotations(bad)


def test_abstention_report_is_included_in_evaluation_report():
    result = _result()
    windows = harness.load_annotations(_annotations())
    report = protocol.evaluate(
        result,
        windows,
        training=windows,
        modes=("B2_VLM_ONLY", "B3_HYBRID"),
    )
    abstention = report["abstention"]
    assert abstention["annotated_confirmed"] == 1
    assert abstention["predicted_states"]["confirmed"] == 1
    assert abstention["event_abstention_rate"] == 0.0
    assert abstention["quality_issues"] == ["low_track_coverage"]
    assert abstention["needs_review"] is True
    assert abstention["thresholds"]["track_coverage"] == 0.5

    # A confirmed annotation with no matching event is an event-level abstention.
    result["events"] = []
    report2 = protocol.evaluate(result, windows, modes=("B3_HYBRID",))
    assert report2["abstention"]["predicted_states"]["none"] == 1
    assert report2["abstention"]["event_abstention_rate"] == 1.0


def test_harness_cli_filters_clip_and_writes_report(tmp_path, capsys):
    result_path = tmp_path / "result.json"
    annotations_path = tmp_path / "annotations.json"
    out_path = tmp_path / "report.json"
    result_path.write_text(json.dumps(_result()))
    annotations_path.write_text(json.dumps(_annotations()))

    code = harness.main(
        [
            "--result",
            str(result_path),
            "--annotations",
            str(annotations_path),
            "--clip-id",
            "clip-2",
            "--modes",
            "B0_MAJORITY,B3_HYBRID",
            "--out",
            str(out_path),
        ]
    )
    assert code == 0
    report = json.loads(out_path.read_text())
    assert report["annotated_windows"] == 1
    assert set(report["variants"]) == {"B0_MAJORITY", "B3_HYBRID"}
    assert capsys.readouterr().out == ""

    code = harness.main(
        [
            "--result",
            str(result_path),
            "--annotations",
            str(annotations_path),
            "--research-export",
        ]
    )
    assert code == 0
    exported = json.loads(capsys.readouterr().out)
    assert exported["research_output"] is True
    assert "summary" not in exported or "composite" not in exported["summary"]



def test_pose_fallback_manifest_does_not_invent_an_executed_prompt():
    result = _result()
    manifest = result["provenance"]["manifest"]
    manifest["models"]["vlm"]["model_used"] = None
    manifest["prompt"]["hash"] = None
    manifest["prompt"]["source_hash"] = "prompt-source"
    result["events"] = []
    windows = harness.load_annotations(_annotations())
    report = protocol.evaluate(result, windows, modes=("B4_POSE_FALLBACK",))
    assert report["manifest"]["prompt_hash"] is None
    assert report["manifest"]["prompt_applied"] is False
    assert report["manifest"]["prompt_source_hash"] == "prompt-source"
    metrics = report["variants"]["B4_POSE_FALLBACK"]["event_detection"]
    assert metrics["precision"] is None
    assert metrics["recall"] == 0.0
    assert metrics["f1"] == 0.0
    first = report["evaluation_version"]
    manifest["prompt"]["source_hash"] = "changed-source"
    assert protocol.evaluation_version(result) != first
    manifest["models"]["vlm"]["model_used"] = "actual-model"
    with pytest.raises(protocol.EvaluationRejected, match="prompt hash"):
        protocol.evaluate(result, windows, modes=("B3_HYBRID",))


def test_missing_prompt_source_is_still_rejected_in_fallback():
    result = _result()
    manifest = result["provenance"]["manifest"]
    manifest["models"]["vlm"]["model_used"] = None
    manifest["prompt"]["hash"] = None
    with pytest.raises(protocol.EvaluationRejected, match="prompt hash"):
        protocol.validate_manifest(result)
