"""Engine Prometheus endpoint and single-process data-dir lock."""

from __future__ import annotations

import time

import pytest
from fastapi.testclient import TestClient

import main
from core import config, instance_lock, jobs, pipeline, telemetry


def _wait_terminal(job_id: str, timeout: float = 5.0) -> dict:
    end = time.time() + timeout
    while time.time() < end:
        job = jobs.get(job_id)
        if job and job["state"] in ("completed", "failed", "cancelled"):
            return job
        time.sleep(0.01)
    raise AssertionError(f"job {job_id} did not finish")


def test_metrics_registry_renders_prometheus_text_and_escapes_labels():
    telemetry.reset_for_tests()
    telemetry.inc_counter("engine_test_total", {"route": '/x/"q"\n'}, 2, "Test counter")
    telemetry.set_gauge("engine_test_gauge", 3.5, {"state": "queued"}, "Test gauge")
    telemetry.observe_histogram(
        "engine_test_seconds", 0.02, {"method": "GET"}, [0.01, 0.1], "Test histogram"
    )
    output = telemetry.render()
    assert "# TYPE engine_test_total counter" in output
    assert 'engine_test_total{route="/x/\\"q\\"\\n"} 2' in output
    assert 'engine_test_gauge{state="queued"} 3.5' in output
    assert 'engine_test_seconds_bucket{method="GET",le="0.01"} 0' in output
    assert 'engine_test_seconds_bucket{method="GET",le="0.1"} 1' in output
    assert 'engine_test_seconds_bucket{method="GET",le="+Inf"} 1' in output
    assert 'engine_test_seconds_sum{method="GET"} 0.02' in output


def test_metrics_endpoint_requires_service_token_and_exposes_http_and_job_gauges(
    monkeypatch,
):
    telemetry.reset_for_tests()
    monkeypatch.setattr(config.settings, "service_token", "s3cret")
    with TestClient(main.app) as client:
        denied = client.get("/metrics")
        assert denied.status_code == 403
        allowed = client.get("/metrics", headers={"x-service-token": "s3cret"})
        assert allowed.status_code == 200
        assert allowed.headers["content-type"].startswith("text/plain")
        body = allowed.text
        assert "coachxyz_engine_process_uptime_seconds" in body
        assert 'coachxyz_engine_jobs{state="queued"}' in body
        assert "coachxyz_engine_http_requests_total" in body
        assert "coachxyz_engine_state_ready 1" in body
        assert "coachxyz_engine_expired_leases 0" in body


def test_http_metrics_use_route_templates_and_status_codes():
    telemetry.reset_for_tests()
    with TestClient(main.app) as client:
        assert client.get("/jobs/missing").status_code == 404
        body = client.get("/metrics").text
    assert (
        'coachxyz_engine_http_requests_total{method="GET",route="/jobs/{job_id}",status="404"} 1'
        in body
    )
    assert "jobs/missing" not in body


def test_job_execution_records_outcome_and_duration():
    telemetry.reset_for_tests()
    original = pipeline.run
    pipeline.run = lambda job_id, params: {"events": 0, "needs_review": False}
    try:
        jobs.create("metric-job", {"video_key": "raw/x/primary/a.mp4"})
        job = _wait_terminal("metric-job")
        assert job["state"] == "completed"
    finally:
        pipeline.run = original
    body = telemetry.render()
    assert 'coachxyz_engine_job_outcomes_total{state="completed"} 1' in body
    assert "coachxyz_engine_job_duration_seconds_count 1" in body


def test_instance_lock_blocks_a_second_engine_on_the_same_data_dir(tmp_path):
    lock = tmp_path / "data"
    path = instance_lock.acquire(lock)
    try:
        assert path == lock / ".engine.lock"
        assert instance_lock.held()
        with pytest.raises(instance_lock.InstanceLockError):
            instance_lock.acquire(lock)
    finally:
        instance_lock.release()
    assert not instance_lock.held()
    # Released lock can be reacquired.
    instance_lock.acquire(lock)
    instance_lock.release()


def test_app_lifespan_holds_and_releases_the_data_dir_lock():
    with TestClient(main.app) as client:
        assert client.get("/health").status_code == 200
        assert instance_lock.held()
        with pytest.raises(instance_lock.InstanceLockError):
            instance_lock.acquire(config.settings.data_dir)
    assert not instance_lock.held()


def test_lifespan_drains_active_worker_before_releasing_lock(monkeypatch):
    import threading

    started = threading.Event()
    allow_finish = threading.Event()
    observed = []

    def run(job_id, params):
        started.set()
        assert allow_finish.wait(5)
        observed.append(instance_lock.held())
        return {}

    monkeypatch.setattr(pipeline, "run", run)
    with TestClient(main.app):
        jobs.create("drain", {})
        assert started.wait(5)
        timer = threading.Timer(0.1, allow_finish.set)
        timer.start()
    timer.join()
    assert observed == [True]
    assert jobs.require("drain")["state"] == "completed"
    assert not instance_lock.held()
