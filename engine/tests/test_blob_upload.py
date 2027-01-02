"""Opt-in live Private Blob qualification with an isolated signer namespace."""

import os
import uuid
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from core import config, jobs, storage
from core import video as media_video


@pytest.mark.skipif(
    os.getenv("RUN_BLOB_INTEGRATION") != "1", reason="requires an isolated Blob signer"
)
def test_blob_scan_analysis_export_and_cleanup(monkeypatch, video, wait):
    signer = os.environ["BLOB_SIGNER_URL"]
    token = os.environ["BLOB_TEST_SERVICE_TOKEN"]
    monkeypatch.setattr(config.settings, "storage_backend", "blob")
    monkeypatch.setattr(config.settings, "blob_signer_url", signer)
    monkeypatch.setattr(config.settings, "service_token", token)
    monkeypatch.setattr(config.settings, "defer_annotated_render", True)
    from main import app

    store = storage.backend()
    job_id = "blob-test-" + uuid.uuid4().hex
    media = Path(video).read_bytes()
    key = None
    try:
        with TestClient(app, headers={"x-service-token": token}) as api:
            intent_reply = api.post(
                "/upload-intent",
                json={
                    "filename": "test.mp4",
                    "mime_type": "video/mp4",
                    "size_bytes": len(media),
                },
            )
            assert intent_reply.status_code == 200, intent_reply.text
            intent = intent_reply.json()
            key = intent["key"]
            slot = intent["upload"]
            assert slot["mode"] == "presigned_put"
            assert (
                httpx.put(
                    slot["url"], headers=slot["headers"], content=media + b"x"
                ).status_code
                >= 400
            )
            assert (
                httpx.put(
                    slot["url"], headers=slot["headers"], content=media
                ).status_code
                == 200
            )
            assert store.size(key) == len(media)
            # The same upload capability cannot replace an accepted original.
            assert (
                httpx.put(
                    slot["url"], headers=slot["headers"], content=media
                ).status_code
                >= 400
            )
            scanned = api.post(
                "/scan-from-key",
                json={"storage_key": key, "session_token": intent["session_token"]},
            )
            assert scanned.status_code == 200, scanned.text
            assert scanned.json()["player_count"] == 2
            created = api.post(
                "/jobs",
                json={
                    "job_id": job_id,
                    "session_token": intent["session_token"],
                    "player_index": 1,
                    "sport": "basketball",
                },
            )
            assert created.status_code == 202, created.text
            assert wait(job_id, timeout=180)["state"] == "completed"
            assert api.get(f"/jobs/{job_id}/export").json()["state"] == "idle"
            assert api.post(f"/jobs/{job_id}/export").status_code == 202
            assert wait(jobs.export_id(job_id), timeout=180)["state"] == "completed"
            assert api.get(f"/jobs/{job_id}/export").json()["state"] == "ready"
            for variant in ("source", "annotated"):
                response = api.get(
                    f"/download/{job_id}?view={variant}&delivery=direct",
                    follow_redirects=False,
                )
                assert response.status_code == 302
                url = response.headers["location"]
                partial = httpx.get(url, headers={"Range": "bytes=0-15"})
                assert partial.status_code == 206 and len(partial.content) == 16
            with store.local_copy(
                storage.result_key(jobs.export_id(job_id), "analysis.mp4")
            ) as result:
                assert media_video.probe(result).duration == pytest.approx(
                    media_video.probe(video).duration, abs=0.1
                )
            assert api.delete(f"/jobs/{job_id}").status_code == 200
            assert not store.exists(
                storage.result_key(jobs.export_id(job_id), "analysis.mp4")
            )
    finally:
        store.delete_prefix(f"results/{job_id}/")
        store.delete_prefix(f"results/{jobs.export_id(job_id)}/")
        if key:
            store.delete(key)
