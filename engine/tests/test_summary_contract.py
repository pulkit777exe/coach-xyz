import json
from pathlib import Path

import numpy as np

from core import result, sports
from core.judge import Judgement
from core.motion import Candidate
from core.summary_contract import (
    EXPECTED_SUMMARY_KEYS,
    REQUIRED_SUMMARY_KEYS,
    SUMMARY_SCHEMA_VERSION,
    build_summary,
    is_contract_summary,
    resolve_internal_result,
    resolve_internal_summary,
    validate_summary,
)
from core.track import Track
from core.video import Media

# Canonical fixture shared across engine, server and web (see contracts/README.md).
FIXTURE = Path(__file__).resolve().parents[2] / "contracts" / "analysis" / "analysis_summary.v5.json"


def _track(
    rises: dict[float, float] | None = None, rate: int = 12, seconds: int = 10
) -> Track:
    rises = rises or {2.0: 0.6}
    t = np.arange(0, seconds, 1 / rate)
    lm = np.full((len(t), 33, 4), 0.5, np.float32)
    lm[:, :, 3] = 1.0
    lm[:, 11, :2] = [0.45, 0.4]
    lm[:, 12, :2] = [0.55, 0.4]
    lm[:, 23, :2] = [0.46, 0.6]
    lm[:, 24, :2] = [0.54, 0.6]
    lm[:, 16, 1] = 0.6
    for centre, height in rises.items():
        lm[:, 16, 1] -= height * np.clip(1 - np.abs(t - centre) / 0.5, 0, None)
    return Track(
        t,
        lm,
        np.tile([350, 0, 650, 650.0], (len(t), 1)),
        np.ones(len(t), np.float32),
        1000,
        1000,
        rate,
    )


def _build(judgement: Judgement | None = None, cands: list[Candidate] | None = None):
    pack = sports.load("basketball")
    track = _track()
    media = Media(duration=10.0, fps=12.0, has_audio=False, codec="h264")
    if judgement is None:
        judgement = Judgement(
            source="rules",
            sport="basketball",
            verdicts={
                0: {
                    "is_event": True,
                    "type": "shot",
                    "result": "made",
                    "feedback": "Good look.",
                    "confidence": 0.8,
                    "ratings": {},
                }
            },
        )
    if cands is None:
        cands = [Candidate(24, 2.0, 1.0, "right")]
    return result.build(
        "job",
        {"angle": "side"},
        pack,
        track,
        media,
        cands,
        judgement,
        [],
        angle="side",
        angle_source="declared",
    )


def test_summary_contract_fixture_is_valid():
    payload = json.loads(FIXTURE.read_text())
    assert payload["schema_version"] == SUMMARY_SCHEMA_VERSION
    assert validate_summary(payload) == []
    for key in REQUIRED_SUMMARY_KEYS:
        assert key in payload


def test_build_summary_matches_contract_shape():
    out = _build()
    summary = build_summary(out)
    assert summary["schema_version"] == out["schema_version"] == SUMMARY_SCHEMA_VERSION
    assert validate_summary(summary) == []
    for key in REQUIRED_SUMMARY_KEYS:
        assert key in summary
    # Expected keys are the stable v5 surface; allow additive keys, but flag missing.
    missing = [k for k in EXPECTED_SUMMARY_KEYS if k not in summary]
    assert missing == []


def test_build_summary_shot_event_shape():
    out = _build()
    summary = build_summary(out)
    assert len(summary["shot_events"]) == 1
    ev = summary["shot_events"][0]
    for k in (
        "timestamp",
        "event_type",
        "form_score",
        "feedback",
        "event_state",
        "confirmed",
    ):
        assert k in ev
    assert ev["event_state"] == "confirmed"
    assert ev["confirmed"] is True


def test_is_contract_summary_discriminates_shapes():
    out = _build()
    internal = out["summary"]
    contract = build_summary(out)
    assert is_contract_summary(contract) is True
    assert is_contract_summary(internal) is False
    assert is_contract_summary({}) is False


def test_resolve_internal_summary_accepts_internal_result():
    out = _build()
    s = resolve_internal_summary(out)
    assert s is out["summary"]
    assert s["rating"] == out["summary"]["rating"]
    assert s["focus_areas"] == out["summary"]["focus_areas"]


def test_resolve_internal_summary_accepts_contract_shape():
    out = _build()
    contract = build_summary(out)
    s = resolve_internal_summary(contract)
    assert s["rating"] == contract["overall_rating"]
    assert s["events"] == contract["total_events"]
    assert s["focus_areas"] == contract["top_tips"]
    assert s["average_score"] == contract["average_score"]
    assert s["confidence_kind"] == contract["confidence_kind"]
    # contract success_rate is 0-1; internal is percent
    if contract["success_rate_percent"] is not None:
        assert s["success_rate"] == contract["success_rate_percent"]


def test_resolve_internal_result_accepts_contract_summary():
    out = _build()
    contract = build_summary(out)
    normalized = resolve_internal_result(contract)
    assert isinstance(normalized["summary"], dict)
    assert "rating" in normalized["summary"]
    assert normalized["summary"]["rating"] == contract["overall_rating"]
    assert isinstance(normalized["events"], list)
    assert len(normalized["events"]) == len(contract["shot_events"])
    ev = normalized["events"][0]
    assert ev["type"] == contract["shot_events"][0]["event_type"]
    assert ev["t"] == contract["shot_events"][0]["timestamp"]


def test_exports_accept_contract_shaped_result(tmp_path):
    from core import exports

    out = _build()
    contract = build_summary(out)
    # exports should handle contract-shaped input without crashing
    paths = exports.write_all(contract, str(tmp_path))
    assert "session.csv" in paths
    assert "events.csv" in paths
    session = (tmp_path / "session.csv").read_text(encoding="utf-8-sig")
    assert "overall_rating" not in session  # csv header uses internal names
    assert "rating" in session.splitlines()[0]
    # rating value should be present
    assert str(contract["overall_rating"]) in session


def test_validate_summary_accepts_valid_drill_cards():
    payload = json.loads(FIXTURE.read_text())
    payload["drill_cards"] = [
        {
            "title": "Wall release drill",
            "why": "Improve release timing",
            "cue": "Elbow under ball",
            "reps": "3x10",
            "success_criteria": "8/10 clean releases",
        },
        {
            "title": "Balance holds",
            "why": None,
            "cue": None,
            "reps": None,
            "success_criteria": None,
        },
    ]
    assert validate_summary(payload) == []


def test_validate_summary_missing_drill_cards_is_not_error():
    payload = json.loads(FIXTURE.read_text())
    payload.pop("drill_cards", None)
    assert validate_summary(payload) == []


def test_build_summary_includes_movement_map():
    out = _build()
    summary = build_summary(out)
    movement_map = summary["movement_map"]
    assert movement_map is not None
    assert movement_map["scope"] == "image_frame"
    assert movement_map["cols"] == 24 and movement_map["rows"] == 14
    assert len(movement_map["grid"]) == 14
    assert all(len(row) == 24 for row in movement_map["grid"])
    assert sum(sum(row) for row in movement_map["grid"]) == movement_map["samples"]


def test_build_summary_includes_provenance_manifest():
    out = _build()
    summary = build_summary(out)
    prov = summary["provenance"]
    # Full manifest must be passed through for evaluation/protocol consumers.
    assert isinstance(prov.get("manifest"), dict)
    assert prov["manifest"].get("manifest_version") == 1
    assert prov["manifest"].get("video") is not None
    assert prov["manifest"].get("camera") is not None
    # Existing normalized fields remain.
    assert prov["engine"]
    assert prov["sport"] == "basketball"
    assert "sport_pack_version" in prov


def test_contract_round_trip_preserves_event_and_measurement_fields():
    out = _build()
    # Inject fields that are present on real results but may not be set by the
    # minimal rules-only builder (qualitative_rating is VLM-only).
    ev = out["events"][0]
    ev["side"] = "right"
    ev["score_source"] = "measured"
    assert ev.get("coverage_detail") is not None
    m = ev["measurements"][0]
    m["qualitative_rating"] = "consistent"
    m["source_t"] = [2.0, 2.08]
    m["skipped"] = False
    m["view_verified"] = True
    m["phase"] = m.get("phase") or "release"
    m["phase_scope"] = m.get("phase_scope") or ["release"]
    m["required_landmarks"] = m.get("required_landmarks") or ["right_elbow"]
    m["required_objects"] = m.get("required_objects") or []
    m["quality_gate"] = m.get("quality_gate") or "landmark_visibility"
    m["metric"] = m.get("metric") or "right_elbow_angle"
    m["confidence_kind"] = m.get("confidence_kind") or "landmark_visibility"

    summary = build_summary(out)
    shot = summary["shot_events"][0]
    # Event-level fields are exposed in the contract summary.
    assert shot["id"] == ev["id"]
    assert shot["index"] == ev["index"]
    assert shot["side"] == "right"
    assert shot["score_source"] == "measured"
    assert shot["confidence_kind"] == ev["confidence_kind"]
    assert shot["pose_confidence"] == ev["pose_confidence"]
    assert shot["coverage_detail"] == ev["coverage_detail"]

    crit = shot["weighted_scoring"]["criteria"][0]
    for key in (
        "qualitative_rating",
        "view_verified",
        "phase",
        "phase_scope",
        "required_landmarks",
        "required_objects",
        "quality_gate",
        "confidence_kind",
        "skipped",
        "source_t",
        "metric",
        "confidence",
    ):
        assert key in crit
    assert crit["qualitative_rating"] == "consistent"
    assert crit["source_t"] == [2.0, 2.08]
    assert crit["skipped"] is False

    # Reverse adapter must round-trip these fields losslessly.
    normalized = resolve_internal_result(summary)
    nev = normalized["events"][0]
    assert nev["id"] == ev["id"]
    assert nev["index"] == ev["index"]
    assert nev["side"] == "right"
    assert nev["score_source"] == "measured"
    assert nev["confidence_kind"] == ev["confidence_kind"]
    assert nev["pose_confidence"] == ev["pose_confidence"]
    assert nev["coverage_detail"] == ev["coverage_detail"]

    nm = nev["measurements"][0]
    assert nm["qualitative_rating"] == "consistent"
    assert nm["view_verified"] is True
    assert nm["phase"] == m["phase"]
    assert nm["phase_scope"] == m["phase_scope"]
    assert nm["required_landmarks"] == m["required_landmarks"]
    assert nm["required_objects"] == m["required_objects"]
    assert nm["quality_gate"] == m["quality_gate"]
    assert nm["confidence_kind"] == m["confidence_kind"]
    assert nm["skipped"] is False
    assert nm["source_t"] == [2.0, 2.08]
    assert nm["metric"] == m["metric"]


def test_resolve_internal_result_preserves_provenance_manifest():
    out = _build()
    contract = build_summary(out)
    normalized = resolve_internal_result(contract)
    # Top-level provenance (including manifest) must survive normalization.
    assert isinstance(normalized.get("provenance"), dict)
    manifest = normalized["provenance"].get("manifest")
    assert isinstance(manifest, dict)
    assert manifest.get("manifest_version") == 1


def test_validate_summary_rejects_malformed_movement_map():
    payload = json.loads(FIXTURE.read_text())
    payload["movement_map"] = {
        "cols": 2,
        "rows": 2,
        "grid": [[0, 1]],
        "camera_motion": "dolly",
    }
    issues = validate_summary(payload)
    assert "movement_map.grid row count must equal rows" in issues
    assert "movement_map.camera_motion must be static, panning, or unknown" in issues

    payload["movement_map"] = {"cols": 0, "rows": 2, "grid": [[], []]}
    assert "movement_map.cols must be a positive integer" in validate_summary(payload)

    payload["movement_map"] = "not an object"
    assert "movement_map must be an object or null" in validate_summary(payload)

    payload["movement_map"] = {
        "cols": 2,
        "rows": 2,
        "grid": [[0, 1], [1, 0]],
        "focus": {"label": "", "grid": [[0, 1]]},
    }
    issues = validate_summary(payload)
    assert "movement_map.focus.label must be a non-empty string" in issues
    assert "movement_map.focus.grid row count must equal rows" in issues

    # NaN / Infinity are not valid JSON numbers and must not pass the cell check.
    payload["movement_map"] = {"cols": 1, "rows": 1, "grid": [[float("nan")]]}
    assert any("non-negative numbers" in i for i in validate_summary(payload))
    payload["movement_map"] = {"cols": 1, "rows": 1, "grid": [[float("inf")]]}
    assert any("non-negative numbers" in i for i in validate_summary(payload))


def test_validate_summary_drill_cards_must_be_list():
    payload = json.loads(FIXTURE.read_text())
    payload["drill_cards"] = {"title": "Not a list"}
    assert validate_summary(payload) == ["drill_cards must be a list"]


def test_validate_summary_drill_card_item_must_be_object():
    payload = json.loads(FIXTURE.read_text())
    payload["drill_cards"] = ["not-an-object"]
    assert validate_summary(payload) == ["drill_cards[0] must be an object"]


def test_validate_summary_drill_card_title_must_be_non_empty_string():
    payload = json.loads(FIXTURE.read_text())
    payload["drill_cards"] = [
        {"title": ""},
        {"title": "   "},
        {"title": None},
        {"why": "missing title"},
    ]
    assert validate_summary(payload) == [
        "drill_cards[0].title must be a non-empty string",
        "drill_cards[1].title must be a non-empty string",
        "drill_cards[2].title must be a non-empty string",
        "drill_cards[3].title must be a non-empty string",
    ]


def test_validate_summary_drill_card_optional_field_type():
    payload = json.loads(FIXTURE.read_text())
    payload["drill_cards"] = [
        {
            "title": "Drill",
            "why": 123,
            "cue": ["bad"],
            "reps": {"bad": True},
            "success_criteria": False,
        }
    ]
    assert validate_summary(payload) == [
        "drill_cards[0].why must be a string or null",
        "drill_cards[0].cue must be a string or null",
        "drill_cards[0].reps must be a string or null",
        "drill_cards[0].success_criteria must be a string or null",
    ]


def test_drill_cards_telemetry_logged(caplog):
    import logging

    with caplog.at_level(logging.INFO, logger="engine.result"):
        _build()
    messages = [
        r.getMessage()
        for r in caplog.records
        if "drill_cards_telemetry" in r.getMessage()
    ]
    assert len(messages) == 1
    msg = messages[0]
    assert "job_id=job" in msg
    assert "drill_cards_model_count=0" in msg
    assert "drill_cards_invalid_dropped=0" in msg
    assert "drill_cards_fallback_synthesized=True" in msg
    assert "drill_cards_final_count=1" in msg


def test_drill_cards_telemetry_model_cards_no_fallback(caplog):
    import logging

    judgement = Judgement(
        source="model",
        sport="basketball",
        verdicts={
            0: {
                "is_event": True,
                "type": "shot",
                "result": "made",
                "feedback": "Good look.",
                "confidence": 0.8,
                "ratings": {},
            }
        },
        drill_cards=[
            {
                "title": "Wall release",
                "why": "Timing",
                "cue": "Elbow up",
                "reps": "3x10",
                "success_criteria": "Clean",
            },
        ],
    )
    with caplog.at_level(logging.INFO, logger="engine.result"):
        out = _build(judgement=judgement)
    messages = [
        r.getMessage()
        for r in caplog.records
        if "drill_cards_telemetry" in r.getMessage()
    ]
    assert len(messages) == 1
    msg = messages[0]
    assert "source=model" in msg
    assert "drill_cards_model_count=1" in msg
    assert "drill_cards_invalid_dropped=0" in msg
    assert "drill_cards_fallback_synthesized=False" in msg
    assert "drill_cards_final_count=1" in msg
    assert "has_structured_fields=True" in msg
    assert out["summary"]["drill_cards"][0]["title"] == "Wall release"


def test_drill_cards_telemetry_fallback_synthesized(caplog):
    import logging

    judgement = Judgement(
        source="model",
        sport="basketball",
        verdicts={
            0: {
                "is_event": True,
                "type": "shot",
                "result": "made",
                "feedback": "Good look.",
                "confidence": 0.8,
                "ratings": {},
            }
        },
        drill_cards=[],
        priority_drill="Balance holds",
        focus_areas=["Balance"],
    )
    with caplog.at_level(logging.INFO, logger="engine.result"):
        out = _build(judgement=judgement)
    messages = [
        r.getMessage()
        for r in caplog.records
        if "drill_cards_telemetry" in r.getMessage()
    ]
    assert len(messages) == 1
    msg = messages[0]
    assert "drill_cards_model_count=0" in msg
    assert "drill_cards_invalid_dropped=0" in msg
    assert "drill_cards_fallback_synthesized=True" in msg
    assert "drill_cards_final_count=1" in msg
    assert out["summary"]["drill_cards"][0]["title"] == "Balance holds"
