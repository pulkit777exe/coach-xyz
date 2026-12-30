import pytest

from core import config, db, jobs, scan_service, sessions, storage
from core.errors import EngineError
from core.job_params import JobRequest, build_params, source_available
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
    entry = {
        "video_key": "raw/tok/primary/" + "a" * 32 + ".mp4",
        "sha256": "sha",
        "players": [],
    }

    def fake_angle(token, label):
        assert token == "tok"
        assert label == "primary"
        return "primary", entry

    monkeypatch.setattr("core.job_params.sessions.angle", fake_angle)

    params = build_params(
        JobRequest(session_token="tok", sport="basketball", render=False, meta={"k": 1})
    )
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


def test_reanalysis_reuses_the_exact_clip_and_athlete_after_the_scan_expires(
    monkeypatch,
):
    monkeypatch.setattr(jobs, "submit", lambda _job_id: None)
    token = sessions.new_token()
    side = storage.raw_key(token, "side")
    primary = storage.raw_key(token, "primary")
    replacement = storage.raw_key(token, "side")
    original = {"player_index": 2, "signature": [0.1, 0.2]}
    for key in (side, primary, replacement):
        path = storage.backend().path(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(b"fixture")

    sessions.add_angle(token, "primary", {"video_key": primary, "players": []})
    sessions.add_angle(
        token, "side", {"video_key": side, "players": [original], "sha256": "scan"}
    )
    req = JobRequest(session_token=token, video_key=side, angle="side", player_index=2)
    original_params = jobs.create("original", lambda: build_params(req))["params"]
    db.run("UPDATE jobs SET state='completed' WHERE id='original'")

    sessions.add_angle(token, "side", {"video_key": replacement, "players": []})
    with pytest.raises(EngineError, match="selected clip changed"):
        build_params(req)

    monkeypatch.setattr(config.settings, "session_ttl_s", -1)
    assert sessions.expire(preview=True) == 1
    assert db.one("SELECT token FROM sessions WHERE token=?", (token,)) is not None
    assert sessions.expire() == 1
    assert sessions.purge_uploads(preview=True) == 2
    assert storage.backend().exists(primary) and storage.backend().exists(replacement)
    assert sessions.purge_uploads() == 2
    assert source_available("original")

    rerun = JobRequest(source_job_id="original")
    child = jobs.create("child", lambda: build_params(rerun))
    assert child["params"] == original_params
    db.run("DELETE FROM jobs WHERE id='original'")
    assert sessions.purge_uploads() == 0
    db.run("DELETE FROM jobs WHERE id='child'")
    assert sessions.purge_uploads() == 1
    assert not storage.backend().exists(side)
