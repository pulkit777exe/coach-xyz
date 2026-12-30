"""Request/job correlation ids in engine logs and responses."""

from __future__ import annotations

import logging

from fastapi.testclient import TestClient

import main
from core import context, jobs


def test_http_middleware_echoes_incoming_request_id_and_generates_one():
    with TestClient(main.app) as client:
        supplied = client.get("/health", headers={"x-request-id": "req-abc-123"})
        assert supplied.status_code == 200
        assert supplied.headers["X-Request-Id"] == "req-abc-123"

        generated = client.get("/health")
        assert generated.status_code == 200
        assert generated.headers["X-Request-Id"]
        assert generated.headers["X-Request-Id"] != "req-abc-123"


def test_forbidden_response_still_carries_request_id(monkeypatch):
    monkeypatch.setattr(main.config.settings, "service_token", "secret")
    with TestClient(main.app) as client:
        response = client.get("/health/deep", headers={"x-request-id": "denied-1"})
        assert response.status_code == 403
        assert response.headers["X-Request-Id"] == "denied-1"


def test_json_formatter_includes_request_and_job_correlation():
    formatter = main.JsonFormatter()
    record = logging.LogRecord(
        name="engine.test",
        level=logging.INFO,
        pathname=__file__,
        lineno=1,
        msg="hello",
        args=(),
        exc_info=None,
    )
    assert "request_id" not in formatter.format(record)
    assert "job_id" not in formatter.format(record)

    req_token = context.set_request_id("req-1")
    job_token = context.set_job_id("job-9")
    try:
        line = formatter.format(record)
        assert '"request_id": "req-1"' in line
        assert '"job_id": "job-9"' in line
    finally:
        context.reset_job_id(job_token)
        context.reset_request_id(req_token)


def test_job_execution_sets_job_id_context_and_resets_it(tmp_path):
    seen: list[str | None] = []

    def fake_run(job_id: str, params: dict):
        seen.append(context.current_job_id())
        return {"events": 0, "needs_review": False}

    from core import pipeline

    original = pipeline.run
    pipeline.run = fake_run
    try:
        jobs.create("ctx-job-1", {"video_key": "raw/x/primary/a.mp4"})
        for _ in range(200):
            job = jobs.get("ctx-job-1")
            if job and job["state"] in ("completed", "failed", "cancelled"):
                break
            import time

            time.sleep(0.01)
        assert jobs.get("ctx-job-1")["state"] == "completed"
    finally:
        pipeline.run = original
    assert seen == ["ctx-job-1"]
    assert context.current_job_id() is None
