"""Opt-in object-storage integration using a disposable S3-compatible bucket."""

import os
import time
import uuid

import boto3
import httpx
import pytest
from fastapi.testclient import TestClient

from core import config, db, sessions, storage
from tests import fakes


@pytest.mark.skipif(
    os.getenv("RUN_S3_INTEGRATION") != "1", reason="requires isolated MinIO"
)
def test_presigned_size_scan_and_expired_intent_cleanup(monkeypatch, tmp_path):
    endpoint = os.environ["S3_TEST_ENDPOINT"]
    bucket = "coachxyz-test-" + uuid.uuid4().hex
    client = boto3.client("s3", endpoint_url=endpoint, region_name="us-east-1")
    client.create_bucket(Bucket=bucket)
    monkeypatch.setattr(config.settings, "storage_backend", "s3")
    monkeypatch.setattr(config.settings, "s3_bucket", bucket)
    monkeypatch.setattr(config.settings, "s3_region", "us-east-1")
    monkeypatch.setattr(config.settings, "s3_endpoint", endpoint)

    from main import app

    video = tmp_path / "fixture.mp4"
    fakes.make_video(str(video))
    media = video.read_bytes()
    try:
        with TestClient(app) as api:
            reply = api.post(
                "/upload-intent",
                json={
                    "filename": "fixture.mp4",
                    "mime_type": "video/mp4",
                    "size_bytes": len(media),
                    "max_upload_bytes": len(media),
                },
            )
            assert reply.status_code == 200, reply.text
            intent = reply.json()
            slot = intent["upload"]
            oversized = httpx.post(
                slot["url"],
                data=slot["fields"],
                files={"file": ("fixture.mp4", media + b"x", "video/mp4")},
            )
            assert oversized.status_code >= 400
            uploaded = httpx.post(
                slot["url"],
                data=slot["fields"],
                files={"file": ("fixture.mp4", media, "video/mp4")},
            )
            assert uploaded.status_code < 300, uploaded.text
            assert storage.backend().size(intent["key"]) == len(media)
            request = {
                "storage_key": intent["key"],
                "session_token": intent["session_token"],
            }
            assert (
                api.post(
                    "/scan-from-key",
                    json={**request, "max_upload_bytes": len(media) - 1},
                ).status_code
                == 413
            )
            scanned = api.post("/scan-from-key", json=request)
            assert scanned.status_code == 200, scanned.text
            assert scanned.json()["file_size_bytes"] == len(media)

            unused = api.post(
                "/upload-intent",
                json={
                    "filename": "unused.mp4",
                    "mime_type": "video/mp4",
                    "size_bytes": len(media),
                },
            ).json()
            unused_slot = unused["upload"]
            uploaded = httpx.post(
                unused_slot["url"],
                data=unused_slot["fields"],
                files={"file": ("unused.mp4", media, "video/mp4")},
            )
            assert uploaded.status_code < 300
            db.run("UPDATE upload_intents SET expires_at=?", (time.time() - 7200,))
            assert sessions.purge_upload_intents(preview=True) == 2
            assert sessions.purge_upload_intents() == 2
            assert storage.backend().exists(intent["key"])
            assert not storage.backend().exists(unused["key"])
    finally:
        for item in client.list_objects_v2(Bucket=bucket).get("Contents", []):
            client.delete_object(Bucket=bucket, Key=item["Key"])
        client.delete_bucket(Bucket=bucket)
