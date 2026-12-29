import json
from pathlib import Path
from typing import get_args

from core.errors import EngineError
from core.failures import FAILURE_CODES, JobStatus
from routes.chat import _refs

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"


def load(rel: str) -> dict:
    return json.loads((CONTRACTS / rel).read_text())


def test_error_envelope_and_failure_codes_match_shared_contract():
    contract = load("api/errors.v1.json")
    envelope = EngineError("INVALID_REQUEST", "bad").to_dict()
    assert set(envelope) == set(contract["envelope_fields"])
    assert envelope["layer"] in contract["layers"]
    assert envelope["layer"] == "engine"
    assert list(FAILURE_CODES) == contract["engine_failure_codes"]


def test_engine_job_status_literal_matches_shared_contract():
    contract = load("api/job_states.v1.json")
    assert list(get_args(JobStatus)) == contract["engine_job_states"]
    assert set(contract["engine_persisted_states"]) <= set(contract["engine_job_states"])
    assert "degraded" in contract["engine_job_states"]
    assert "degraded" not in contract["engine_persisted_states"]


def test_local_upload_intent_matches_shared_contract(tmp_path, monkeypatch):
    from core import config
    from core.scan_service import build_upload_intent

    monkeypatch.setattr(config.settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(config.settings, "storage_backend", "local")
    contract = load("api/upload.v1.json")
    intent = build_upload_intent(
        mime_type="video/mp4",
        filename="clip.mp4",
        size_bytes=1024,
        session_token=None,
        angle="primary",
        max_upload_bytes=10_000_000,
    )
    assert set(intent) == set(contract["intent_response_fields"])
    assert intent["upload"]["mode"] == "multipart"
    assert set(intent["upload"]) == set(contract["multipart_fields"])
    assert intent["key"].startswith(f"raw/{intent['session_token']}/primary/") and intent["key"].endswith(".mp4")


def test_chat_response_reference_fields_match_shared_contract():
    contract = load("api/chat.v1.json")
    refs = _refs("Release at 2.5s see [evt:e1] and 2.5s")
    assert set(contract["response_fields"]) == {"reply", *refs.keys()}
    assert set(refs) == {"timestamp_refs", "event_refs"}
    assert refs["timestamp_refs"] == [2.5]
    assert refs["event_refs"] == ["evt:e1"]
