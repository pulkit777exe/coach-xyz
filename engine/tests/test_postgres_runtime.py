"""Shared-state runtime integration against a disposable PostgreSQL database."""

import os
import time
from concurrent.futures import ThreadPoolExecutor

import pytest

from core import (
    artifacts,
    config,
    db,
    events,
    jobs,
    pipeline,
    postgres_state,
    sessions,
    storage,
)

URL = os.getenv("ENGINE_RUNTIME_TEST_DATABASE_URL")
pytestmark = pytest.mark.skipif(
    not URL, reason="requires isolated PostgreSQL runtime test database"
)


@pytest.fixture
def shared(monkeypatch):
    monkeypatch.setattr(config.settings, "state_database_url", URL)
    postgres_state.provision(URL)
    postgres_state.initialize()
    with db.transaction():
        for table in (
            "job_artifacts",
            "execution_attempts",
            "events",
            "jobs",
            "sessions",
            "retired_uploads",
            "upload_intents",
        ):
            db.run(f"DELETE FROM {table}")
    yield
    jobs.shutdown()
    postgres_state.close()


def test_concurrent_claims_publish_one_authoritative_result(
    shared, monkeypatch, tmp_path
):
    calls = []

    def fake_run(job_id, params):
        calls.append(job_id)
        path = tmp_path / "result.json"
        path.write_text('{"summary": {}}')
        artifacts.publish(job_id, storage.backend(), "result.json", str(path), "result")
        return {}

    monkeypatch.setattr(pipeline, "run", fake_run)
    jobs.create("claim-once", {})
    with ThreadPoolExecutor(max_workers=4) as pool:
        list(pool.map(jobs._run, ["claim-once"] * 4))
    assert calls == ["claim-once"]
    job = jobs.require("claim-once")
    assert job["state"] == "completed" and job["attempts"] == 1
    assert jobs.load_result("claim-once") == {"summary": {}}
    assert artifacts.resolve_key("claim-once", "result.json").startswith(
        "engine-attempts/"
    )
    assert [event["type"] for event in events.read("claim-once")].count(
        "job.completed"
    ) == 1


def test_expired_lease_is_reclaimed_and_stale_mutation_rejected(shared):
    jobs.create("expired", {})
    db.run(
        "UPDATE jobs SET state='running', attempts=1, attempt_token='old', lease_until=? WHERE id=?",
        (time.time() - 10, "expired"),
    )
    assert jobs.recover_expired() == 1
    token = postgres_state.claim_context("expired", "old")
    try:
        with pytest.raises(postgres_state.LeaseLost):
            jobs.set_stage("expired", "stale", 99)
    finally:
        postgres_state.reset_claim(token)
    assert jobs.require("expired")["state"] == "queued"
    assert jobs.require("expired")["progress"] == 0


def test_shared_sessions_and_event_order(shared):
    sessions.add_angle("fixture", "primary", {"video_key": "raw/test"})
    sessions.add_angle("fixture", "side", {"video_key": "raw/side"})
    assert sessions.labels("fixture") == ["primary", "side"]
    first = events.emit("scan:fixture", "scan.started", {}, webhook=False)
    second = events.emit("scan:fixture", "scan.completed", {}, webhook=False)
    assert second > first
    assert [item["seq"] for item in events.read("scan:fixture")] == [first, second]


def test_scheduler_recovers_queued_admission_after_process_restart(
    shared, monkeypatch, wait
):
    monkeypatch.setattr(pipeline, "run", lambda *_: {})
    jobs.create("queued-before-restart", {})
    assert jobs.require("queued-before-restart")["state"] == "queued"
    jobs.start_scheduler()
    assert wait("queued-before-restart")["state"] == "completed"


def test_separate_workers_fence_stale_storage_publication(
    shared, monkeypatch, tmp_path
):
    import subprocess
    import sys
    import uuid

    import boto3

    endpoint = os.getenv("S3_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("requires isolated S3-compatible object storage")
    bucket = f"engine-runtime-{uuid.uuid4().hex[:12]}"
    client = boto3.client("s3", endpoint_url=endpoint, region_name="us-east-1")
    client.create_bucket(Bucket=bucket)
    monkeypatch.setattr(config.settings, "storage_backend", "s3")
    monkeypatch.setattr(config.settings, "s3_bucket", bucket)
    monkeypatch.setattr(config.settings, "s3_endpoint", endpoint)
    jobs.create("multiprocess", {})
    marker = tmp_path / "uploaded"
    worker_env = {
        **os.environ,
        "ENGINE_STATE_DATABASE_URL": URL,
        "ENGINE_LEASE_SECONDS": "120",
        "STORAGE_BACKEND": "s3",
        "S3_BUCKET": bucket,
        "S3_ENDPOINT_URL": endpoint,
        "S3_REGION": "us-east-1",
        "ENVIRONMENT": "test",
    }

    def spawn(value, *args):
        return subprocess.Popen(
            [
                sys.executable,
                "-m",
                "tests.shared_state_worker",
                "multiprocess",
                value,
                *args,
            ],
            env={**worker_env, "DATA_DIR": str(tmp_path / value)},
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
        )

    old = spawn("old", str(marker))
    new = None
    try:
        deadline = time.monotonic() + 20
        while (
            not marker.exists() and old.poll() is None and time.monotonic() < deadline
        ):
            time.sleep(0.05)
        assert marker.exists(), (
            old.stderr.read().decode()
            if old.poll() is not None
            else "old worker did not upload"
        )
        old_key = marker.read_text()
        db.run(
            "UPDATE jobs SET lease_until=? WHERE id=?",
            (time.time() - 10, "multiprocess"),
        )
        assert jobs.recover_expired() == 1
        new = spawn("new")
        _, stderr = new.communicate(timeout=25)
        assert new.returncode == 0, stderr.decode()
        assert jobs.require("multiprocess")["state"] == "completed"
        marker.with_suffix(".release").touch()
        _, stderr = old.communicate(timeout=25)
        assert old.returncode == 0, stderr.decode()
        assert jobs.load_result("multiprocess") == {"worker": "new"}
        assert artifacts.resolve_key("multiprocess", "result.json") != old_key
        assert jobs.require("multiprocess")["attempts"] == 2
        assert [item["type"] for item in events.read("multiprocess")].count(
            "job.completed"
        ) == 1
        from routes.jobs import delete_job

        assert delete_job("multiprocess", preserve_cancellation=True) == {"ok": True}
        assert jobs.require("multiprocess")["state"] == "cancelled"
        assert not client.list_objects_v2(Bucket=bucket).get("Contents")
    finally:
        for process in (old, new):
            if process and process.poll() is None:
                process.kill()
                process.wait()
        objects = client.list_objects_v2(Bucket=bucket).get("Contents", [])
        if objects:
            client.delete_objects(
                Bucket=bucket,
                Delete={"Objects": [{"Key": item["Key"]} for item in objects]},
            )
        client.delete_bucket(Bucket=bucket)


def test_http_worker_death_recovers_after_natural_lease_expiry(
    shared, monkeypatch, tmp_path, video
):
    import socket
    import subprocess
    import sys
    import uuid

    import boto3
    import httpx

    endpoint = os.getenv("S3_TEST_ENDPOINT")
    if not endpoint:
        pytest.skip("requires isolated S3-compatible object storage")
    bucket = f"engine-crash-{uuid.uuid4().hex[:12]}"
    client = boto3.client("s3", endpoint_url=endpoint, region_name="us-east-1")
    client.create_bucket(Bucket=bucket)
    monkeypatch.setattr(config.settings, "storage_backend", "s3")
    monkeypatch.setattr(config.settings, "s3_bucket", bucket)
    monkeypatch.setattr(config.settings, "s3_endpoint", endpoint)
    token = "fixture-worker-crash"
    env = {
        **os.environ,
        "ENGINE_STATE_DATABASE_URL": URL,
        "ENGINE_LEASE_SECONDS": "10",
        "ENGINE_WORKERS": "1",
        "STORAGE_BACKEND": "s3",
        "S3_BUCKET": bucket,
        "S3_ENDPOINT_URL": endpoint,
        "S3_REGION": "us-east-1",
        "ENVIRONMENT": "test",
        "ENGINE_RETENTION_MODE": "disabled",
        "SERVICE_TOKEN": token,
        "GEMINI_API_KEY": "ci-fake-model",
        "GEMINI_MIN_INTERVAL_S": "0",
    }
    workers = []
    headers = {"x-service-token": token}

    def start(name, delay):
        with socket.socket() as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        logfile = tmp_path / f"{name}.log"
        with logfile.open("w") as log:
            proc = subprocess.Popen(
                [sys.executable, "-m", "tests.academy_media_smoke", "serve"],
                env={
                    **env,
                    "ENGINE_SMOKE_PORT": str(port),
                    "ENGINE_SMOKE_MODEL_DELAY_S": str(delay),
                    "DATA_DIR": str(tmp_path / name),
                },
                stdout=log,
                stderr=subprocess.STDOUT,
            )
        workers.append(proc)
        base = f"http://127.0.0.1:{port}"
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and proc.poll() is None:
            try:
                if httpx.get(f"{base}/health", timeout=1, trust_env=False).is_success:
                    return proc, base
            except httpx.TransportError:
                pass
            time.sleep(0.1)
        raise AssertionError(
            f"Worker {name} did not start: {logfile.read_text()[-1000:]}"
        )

    def wait_for(client, base, predicate):
        deadline = time.monotonic() + 35
        while time.monotonic() < deadline:
            response = client.get(f"{base}/jobs/crash-fixture", headers=headers)
            response.raise_for_status()
            job = response.json()
            if predicate(job):
                return job
            time.sleep(0.1)
        raise AssertionError(f"Job did not reach expected state: {job}")

    try:
        old, old_base = start("old-http", 8)
        with httpx.Client(timeout=30, trust_env=False) as http:
            with open(video, "rb") as clip:
                scan_response = http.post(
                    f"{old_base}/scan",
                    files={"video": ("training.mp4", clip, "video/mp4")},
                    headers=headers,
                )
            scan_response.raise_for_status()
            scan = scan_response.json()
            admission = http.post(
                f"{old_base}/jobs",
                json={
                    "job_id": "crash-fixture",
                    "session_token": scan["session_token"],
                    "video_key": scan["video_key"],
                    "angle": scan["angle"],
                    "player_index": scan["players"][0]["player_index"],
                },
                headers=headers,
            )
            assert admission.status_code == 202, admission.text
            running = wait_for(http, old_base, lambda job: job["state"] == "running")
            assert running["attempts"] == 1
            old.kill()
            old.wait(timeout=5)
            _, new_base = start("new-http", 0)
            done = wait_for(
                http,
                new_base,
                lambda job: job["state"] in ("completed", "failed", "cancelled"),
            )
            assert done["state"] == "completed" and done["attempts"] == 2, done
            result = http.get(f"{new_base}/jobs/crash-fixture/result", headers=headers)
            result.raise_for_status()
            assert result.json()
        attempts = db.rows(
            "SELECT token, finished_at FROM execution_attempts WHERE job_id=?",
            ("crash-fixture",),
        )
        assert len(attempts) == 2 and all(
            attempt["finished_at"] is not None for attempt in attempts
        )
        assert [item["type"] for item in events.read("crash-fixture")].count(
            "job.completed"
        ) == 1
        verification = artifacts.verify("crash-fixture")
        assert verification["counts"]["total"] > 0 and verification["counts"]["ok"]
    finally:
        for proc in workers:
            if proc.poll() is None:
                proc.kill()
                proc.wait(timeout=5)
        objects = client.list_objects_v2(Bucket=bucket).get("Contents", [])
        if objects:
            client.delete_objects(
                Bucket=bucket,
                Delete={"Objects": [{"Key": item["Key"]} for item in objects]},
            )
        client.delete_bucket(Bucket=bucket)
