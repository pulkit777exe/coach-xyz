import pytest

from core import scan_service, storage
from core.errors import EngineError
from core.job_params import JobRequest, build_params
from core.scan_service import validate_scan_storage_key


def test_raw_key_has_single_canonical_source():
    assert scan_service.RAW_KEY is storage.RAW_KEY


def test_scan_service_does_not_export_dead_parse_raw_key():
    assert not hasattr(scan_service, "parse_raw_key")


def test_validate_scan_storage_key_returns_parsed_parts():
    key = "raw/tok_1/primary/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.mp4"
    parsed = validate_scan_storage_key(key)
    assert parsed == (key, "tok_1", "primary")


def test_validate_scan_storage_key_rejects_foreign_session_or_angle():
    key = "raw/tok_1/primary/a1b2c3d4e5f6a1b2c3d4e5f6a1b2c3d4.mp4"
    with pytest.raises(EngineError) as session_err:
        validate_scan_storage_key(key, session_token="other")
    assert session_err.value.code == "INVALID_REQUEST"

    with pytest.raises(EngineError) as angle_err:
        validate_scan_storage_key(key, angle="side")
    assert angle_err.value.code == "INVALID_REQUEST"


def test_build_params_requires_session_or_upload_key():
    with pytest.raises(EngineError) as err:
        build_params(JobRequest())
    assert err.value.code == "INVALID_REQUEST"


def test_build_params_rejects_unknown_sport():
    with pytest.raises(EngineError) as err:
        build_params(JobRequest(session_token="s", sport="underwater-hockey"))
    assert err.value.code == "INVALID_REQUEST"


def test_build_params_rejects_bad_direct_key_format():
    with pytest.raises(EngineError) as err:
        build_params(JobRequest(video_key="not-a-raw-key.mp4"))
    assert err.value.code == "INVALID_REQUEST"


def test_job_request_does_not_expose_internal_research_param():
    assert "research" not in JobRequest.model_fields


def test_build_params_direct_key_flow_uses_registered_session(monkeypatch):
    key = "raw/tok/side/" + "b" * 32 + ".mp4"
    entry = {"video_key": key, "sha256": "from-session", "players": []}

    def fake_angle(token, label):
        assert (token, label) == ("tok", "side")
        return "side", entry

    monkeypatch.setattr("core.job_params.sessions.angle", fake_angle)
    params = build_params(JobRequest(video_key=key, sha256="client-sha"))

    assert params["video_key"] == key
    assert params["angle"] == "side"
    assert params["sha256"] == "client-sha"  # existing direct-key behavior
    assert params["player"] is None
    assert "research" not in params


def test_build_params_session_flow_returns_pipeline_params(monkeypatch):
    entry = {"video_key": "raw/tok/primary/" + "a" * 32 + ".mp4", "sha256": "sha", "players": []}

    def fake_angle(token, label):
        assert token == "tok"
        assert label == "primary"
        return "primary", entry

    monkeypatch.setattr("core.job_params.sessions.angle", fake_angle)

    params = build_params(JobRequest(session_token="tok", sport="basketball", render=False, meta={"k": 1}))
    assert params == {
        "angle": "primary",
        "sport": "basketball",
        "render": False,
        "meta": {"k": 1},
        "player": None,
        "video_key": entry["video_key"],
        "sha256": "sha",
    }
    assert "research" not in params
    assert "callback_url" not in params
    assert "job_id" not in params


def test_routes_jobs_has_no_dead_exports():
    from routes import jobs as jobs_route

    assert not hasattr(jobs_route, "RAW_KEY")
    assert not hasattr(jobs_route, "__all__")
