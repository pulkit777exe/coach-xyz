from fastapi import FastAPI
from fastapi.testclient import TestClient

from core import db, jobs, storage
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
    monkeypatch.setattr(jobs, "submit", lambda _job_id: None)
    job_id = "range-fixture"
    jobs.create(job_id, {})
    key = storage.result_key(job_id, "analysis.mp4")
    target = storage.backend().path(key)
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"0123456789")
    db.run("UPDATE jobs SET state='completed' WHERE id=?", (job_id,))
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


def test_coach_deletion_removes_render_and_preserves_cancelled_id(monkeypatch):
    monkeypatch.setattr(jobs, "submit", lambda _job_id: None)
    job_id = "deleted-render"
    jobs.create(job_id, {})
    jobs.cancel(job_id)
    target = storage.backend().path(storage.result_key(job_id, "analysis.mp4"))
    target.parent.mkdir(parents=True, exist_ok=True)
    target.write_bytes(b"fixture")
    app = FastAPI()
    app.include_router(job_routes.router)
    app.include_router(legacy.router)
    client = TestClient(app)

    deleted = client.delete(f"/jobs/{job_id}?preserve_cancellation=true")
    assert deleted.status_code == 200
    assert not target.exists()
    assert client.post("/analyze", json={"engine_job_id": job_id}).status_code == 409
