"""Artifact registry: checksums, verification, reconciliation and cleanup."""

from __future__ import annotations

import hashlib
import time

from core import artifacts, db, events, jobs, storage


def _job(job_id: str, state: str = "completed") -> None:
    now = time.time()
    db.run(
        "INSERT INTO jobs(id, state, params, created_at, finished_at) VALUES (?,?,?,?,?)",
        (job_id, state, "{}", now, now),
    )


def _publish(job_id: str, tmp_path, name: str = "result.json", body: bytes = b'{"ok":true}') -> dict:
    src = tmp_path / f"src-{name.replace('/', '-')}"
    src.write_bytes(body)
    return artifacts.publish(job_id, storage.backend(), name, str(src), "export")


def test_publish_records_checksum_size_and_event(tmp_path):
    _job("art-1")
    record = _publish("art-1", tmp_path, body=b'{"hello":"world"}')
    expected = hashlib.sha256(b'{"hello":"world"}').hexdigest()
    assert record["sha256"] == expected
    assert record["size_bytes"] == len(b'{"hello":"world"}')
    assert record["key"] == storage.result_key("art-1", "result.json")
    stored = artifacts.list_for_job("art-1")
    assert len(stored) == 1
    assert stored[0]["sha256"] == expected
    ready = [e for e in events.read("art-1") if e["type"] == "artifact.ready"]
    assert ready[-1]["data"] == {
        "name": "result.json",
        "kind": "export",
        "key": storage.result_key("art-1", "result.json"),
        "size_bytes": len(b'{"hello":"world"}'),
        "sha256": expected,
    }
    verified = artifacts.verify("art-1")
    assert verified["counts"] == {
        "total": 1,
        "ok": True,
        "missing": 0,
        "corrupt": 0,
        "error": 0,
    }
    assert verified["artifacts"][0]["status"] == "ok"


def test_verify_detects_corrupt_and_missing_files(tmp_path):
    _job("art-2")
    _publish("art-2", tmp_path, "events.csv", b"a,b\n1,2\n")
    _publish("art-2", tmp_path, "metrics.csv", b"a,b\n3,4\n")
    store = storage.backend()
    corrupt_path = store.path(storage.result_key("art-2", "events.csv"))
    corrupt_path.write_bytes(b"tampered")
    store.delete(storage.result_key("art-2", "metrics.csv"))

    result = artifacts.verify("art-2")
    assert result["counts"]["missing"] == 1
    assert result["counts"]["corrupt"] == 1
    assert result["counts"]["ok"] is False
    statuses = {item["name"]: item["status"] for item in result["artifacts"]}
    assert statuses == {"events.csv": "corrupt", "metrics.csv": "missing"}

    # Size-only verification still catches both corrupt (size changed) and missing.
    size_only = artifacts.verify("art-2", check_checksum=False)
    assert size_only["counts"]["ok"] is False


def test_reconcile_previews_then_prunes_only_broken_registry_rows(tmp_path):
    _job("art-3")
    healthy = _publish("art-3", tmp_path, "result.json", b'{"ok":true}')
    _publish("art-3", tmp_path, "events.csv", b"a,b\n")
    storage.backend().delete(healthy["key"])

    preview = artifacts.reconcile(preview=True)
    assert preview["broken"] >= 1
    assert preview["removed"] == 0
    assert len(artifacts.list_for_job("art-3")) == 2

    applied = artifacts.reconcile(preview=False)
    assert applied["removed"] >= 1
    remaining = artifacts.list_for_job("art-3")
    assert [row["name"] for row in remaining] == ["events.csv"]
    missing_events = [
        e for e in events.read("art-3") if e["type"] == "artifact.missing"
    ]
    assert missing_events and missing_events[-1]["data"]["name"] == "result.json"


def test_reconcile_preserves_registry_during_storage_outage(tmp_path, monkeypatch):
    _job("art-outage")
    record = _publish("art-outage", tmp_path)

    class RemoteStore:
        def size(self, _key):
            raise ConnectionError("temporary storage outage")

    monkeypatch.setattr(storage, "backend", RemoteStore)
    result = artifacts.reconcile()
    assert result["errors"] == 1
    assert result["removed"] == 0
    assert artifacts.list_for_job("art-outage")[0]["sha256"] == record["sha256"]


def test_size_only_verification_uses_remote_storage_size(tmp_path, monkeypatch):
    _job("art-remote")
    record = _publish("art-remote", tmp_path)

    class RemoteStore:
        def size(self, _key):
            return record["size_bytes"]

    monkeypatch.setattr(storage, "backend", RemoteStore)
    assert artifacts.verify("art-remote", check_checksum=False)["counts"]["ok"] is True


def test_retry_and_purge_clear_artifact_registry(tmp_path, monkeypatch):
    monkeypatch.setattr(jobs, "submit", lambda _job_id: None)
    _job("art-4", state="failed")
    _publish("art-4", tmp_path)
    jobs.retry("art-4")
    assert artifacts.list_for_job("art-4") == []

    _job("art-5", state="completed")
    _publish("art-5", tmp_path)
    monkeypatch.setattr("core.config.settings.result_ttl_s", 1)
    db.run(
        "UPDATE jobs SET finished_at=? WHERE id=?",
        (time.time() - 100, "art-5"),
    )
    assert jobs.purge() >= 1
    assert artifacts.list_for_job("art-5") == []


def test_artifacts_route_lists_and_verifies(tmp_path):
    from routes.jobs import job_artifacts

    _job("art-6")
    _publish("art-6", tmp_path, "result.json", b"{}")
    listed = job_artifacts("art-6")
    assert [row["name"] for row in listed["artifacts"]] == ["result.json"]
    verified = job_artifacts("art-6", verify=True)
    assert verified["counts"]["ok"] is True
