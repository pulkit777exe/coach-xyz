"""Restart and retry recovery.

Jobs and scan sessions live in SQLite and results in object storage, so a
restart is simulated by closing the cached connections and clearing the
thread-local pool: the files remain, the Python state does not. These pin the
promises the modules make in their docstrings:

- ``jobs``: "a restart picks up where it left off" (recover requeues ACTIVE
  jobs, finalizes ones cancelled while running, and leaves terminal ones alone)
- ``sessions``: "a restart no longer loses them"
- ``jobs.load_result``: a completed analysis is still readable from storage
- ``jobs.retry``: only failed/cancelled work is retried, and it is resubmitted
"""

import json
import time

import pytest

from core import db, events, jobs, sessions, storage
from core.errors import EngineError


def _restart() -> None:
    """Drop every open SQLite handle, as a new process would have none."""
    pool = getattr(db._local, "pool", {})
    for connection in pool.values():
        connection.close()
    db._local.pool = {}


@pytest.fixture
def submitted(monkeypatch):
    calls: list[str] = []
    monkeypatch.setattr(jobs, "submit", calls.append)
    return calls


def _insert(job_id: str, state: str, *, cancel: int = 0) -> None:
    jobs.create(job_id, {"meta": {"who": job_id}, "video_key": f"raw/{job_id}.mp4"})
    db.run(
        "UPDATE jobs SET state=?, cancel=?, started_at=1 WHERE id=?",
        (state, cancel, job_id),
    )


def test_recover_requeues_interrupted_jobs(submitted):
    _insert("was-running", "running")
    _insert("was-queued", "queued")
    submitted.clear()
    _restart()

    assert jobs.recover() == 2

    for job_id in ("was-running", "was-queued"):
        job = jobs.get(job_id)
        assert job["state"] == "queued"
        # Params survive the restart, so the requeued run is the same analysis.
        assert job["params"]["video_key"] == f"raw/{job_id}.mp4"
    assert sorted(submitted) == ["was-queued", "was-running"]


def test_recover_finalizes_a_job_cancelled_while_running(submitted):
    _insert("cancel-me", "running", cancel=1)
    submitted.clear()
    _restart()

    assert jobs.recover() == 1

    job = jobs.get("cancel-me")
    assert job["state"] == "cancelled"
    assert job["finished_at"] is not None
    assert submitted == []
    assert events.read("cancel-me")[-1]["type"] == "job.cancelled"


def test_recover_leaves_terminal_jobs_alone(submitted):
    for job_id, state in (
        ("done", "completed"),
        ("failed", "failed"),
        ("cancelled", "cancelled"),
    ):
        _insert(job_id, state)
    submitted.clear()
    _restart()

    assert jobs.recover() == 0
    assert submitted == []
    assert [
        jobs.get(job_id)["state"] for job_id in ("done", "failed", "cancelled")
    ] == [
        "completed",
        "failed",
        "cancelled",
    ]


def test_scan_session_survives_restart():
    token = sessions.new_token()
    sessions.add_angle(
        token,
        "side",
        {"video_key": "raw/restart/side/0123456789abcdef0123456789abcdef.mp4"},
    )
    _restart()

    assert sessions.labels(token) == ["side"]
    # Fallback contract: asking for a missing angle returns what exists.
    assert sessions.angle(token, "front")[0] == "side"


def test_completed_result_survives_restart():
    _insert("persisted", "completed")
    key = storage.result_key("persisted", "result.json")
    path = storage.backend().path(key)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"summary": "kept", "events": []}), encoding="utf-8")

    _restart()

    assert jobs.get("persisted")["state"] == "completed"
    assert jobs.load_result("persisted")["summary"] == "kept"


def test_missing_result_after_restart_is_a_clean_404():
    _restart()
    with pytest.raises(EngineError) as caught:
        jobs.load_result("never-existed")
    assert caught.value.code == "RESULT_NOT_FOUND"


def test_retry_requeues_only_failed_or_cancelled(submitted):
    _insert("retry-me", "failed")
    db.run(
        "UPDATE jobs SET error=?, progress=80, stage='analyze', cancel=1, finished_at=1 WHERE id=?",
        (db.dumps({"code": "INTERNAL_ERROR"}), "retry-me"),
    )
    _insert("done-me", "completed")
    submitted.clear()

    retried = jobs.retry("retry-me")
    assert retried["state"] == "queued"
    assert retried["error"] is None
    assert retried["cancel"] == 0
    assert retried["progress"] == 0
    assert retried["stage"] == ""
    assert submitted == ["retry-me"]

    submitted.clear()
    assert jobs.retry("done-me")["state"] == "completed"
    assert submitted == []


def test_create_is_idempotent_across_restart(submitted):
    jobs.create("once", {})
    _restart()
    submitted.clear()

    again = jobs.create("once", {})

    assert again["id"] == "once"
    assert submitted == []


def test_webhook_outbox_survives_restart(submitted, monkeypatch):
    jobs.create("hooked", {}, callback_url="https://coach.example/hook")
    _restart()

    dispatcher = events.Dispatcher()
    delivered: list[tuple[str, str]] = []
    monkeypatch.setattr(
        dispatcher,
        "deliver",
        lambda e: delivered.append((e["stream"], e["type"])) or True,
    )
    try:
        assert dispatcher.tick() >= 1
    finally:
        dispatcher.stop()

    assert ("hooked", "job.queued") in delivered
    assert all(
        row["delivered"] == 1
        for row in db.rows("SELECT delivered FROM events WHERE stream='hooked'")
    )


def test_webhook_retry_backoff_survives_restart(submitted, monkeypatch):
    jobs.create("waiting", {}, callback_url="https://coach.example/hook")
    db.run(
        "UPDATE events SET attempts=3, next_try=? WHERE stream='waiting'",
        (time.time() + 300,),
    )
    _restart()

    dispatcher = events.Dispatcher()
    monkeypatch.setattr(
        dispatcher, "deliver", lambda _e: pytest.fail("retried too early")
    )
    try:
        assert dispatcher.tick() == 0
    finally:
        dispatcher.stop()


def test_retention_preview_and_purge_preserve_active_jobs(monkeypatch):
    monkeypatch.setattr(jobs, "submit", lambda _job_id: None)
    for job_id, state in (
        ("retention-old", "completed"),
        ("retention-live", "running"),
    ):
        jobs.create(job_id, {})
        db.run(
            "UPDATE jobs SET state=?, finished_at=? WHERE id=?",
            (state, time.time() - 100, job_id),
        )
        result = storage.backend().path(storage.result_key(job_id, "result.json"))
        result.parent.mkdir(parents=True, exist_ok=True)
        result.write_text("{}")
    monkeypatch.setattr("core.config.settings.result_ttl_s", 1)
    assert jobs.purge(preview=True) == 1
    assert jobs.get("retention-old") is not None
    assert storage.backend().exists(storage.result_key("retention-old", "result.json"))
    assert jobs.purge() == 1
    assert jobs.get("retention-old") is None
    assert not storage.backend().exists(
        storage.result_key("retention-old", "result.json")
    )
    assert jobs.require("retention-live")["state"] == "running"
    assert jobs.purge() == 0


def test_webhook_does_not_overtake_an_earlier_event_in_backoff(submitted, monkeypatch):
    jobs.create("ordered", {}, callback_url="https://coach.example/hook")
    jobs.create("unrelated", {}, callback_url="https://coach.example/hook")
    events.emit("ordered", "job.completed", {})
    db.run(
        "UPDATE events SET next_try=? WHERE stream='ordered' AND type='job.queued'",
        (time.time() + 300,),
    )
    dispatcher = events.Dispatcher()
    delivered = []
    monkeypatch.setattr(dispatcher, "deliver", lambda e: delivered.append(e["stream"]) or True)
    try:
        assert dispatcher.tick() == 1
        assert delivered == ["unrelated"]
        db.run("UPDATE events SET next_try=0 WHERE stream='ordered'")
        assert dispatcher.tick() == 2
        assert delivered == ["unrelated", "ordered", "ordered"]
    finally:
        dispatcher.stop()
