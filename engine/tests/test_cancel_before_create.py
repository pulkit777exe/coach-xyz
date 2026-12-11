from fastapi import FastAPI
from fastapi.testclient import TestClient

from core import jobs
from routes import jobs as job_routes
from routes import legacy


def test_cancellation_before_submission_prevents_a_late_start(monkeypatch):
    submissions = []
    monkeypatch.setattr(jobs, "submit", submissions.append)
    app = FastAPI()
    app.include_router(job_routes.router)
    app.include_router(legacy.router)
    client = TestClient(app)
    job_id = "cancelled-before-submit"

    cancelled = client.post(f"/jobs/{job_id}/cancel?reserve_missing=true")
    assert cancelled.status_code == 200
    assert cancelled.json()["state"] == "cancelled"

    response = client.post("/analyze", json={"engine_job_id": job_id})
    assert response.status_code == 409
    assert response.json()["code"] == "CANCELLED"
    assert jobs.create(job_id, {})["state"] == "cancelled"
    assert submissions == []


def test_legacy_video_serves_real_byte_ranges(monkeypatch):
    from pathlib import Path

    from core import storage

    monkeypatch.setattr(jobs, "submit", lambda _job_id: None)
    job_id = "range-fixture"
    jobs.create(job_id, {})
    key = storage.result_key(job_id, "analysis.mp4")
    target = storage.backend().root / Path(key)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"0123456789")
    app = FastAPI()
    app.include_router(legacy.router)
    client = TestClient(app)
    path = f"/download/{job_id}"

    assert client.get(path).content == b"0123456789"
    partial = client.get(path, headers={"Range": "bytes=3-5"})
    assert partial.status_code == 206
    assert partial.headers["content-range"] == "bytes 3-5/10"
    assert partial.headers["content-length"] == "3"
    assert partial.content == b"345"
    suffix = client.get(path, headers={"Range": "bytes=-2"})
    assert suffix.status_code == 206
    assert suffix.content == b"89"
    assert client.get(path, headers={"Range": "bytes=20-"}).status_code == 416
