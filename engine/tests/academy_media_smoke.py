"""Exercise real service and database boundaries using synthetic pose and model output."""

import os
import sys
import tempfile
import time
import uuid
from pathlib import Path
from urllib.parse import quote

import httpx

from . import fakes


def serve():
    import uvicorn

    from core import pipeline
    from core.errors import EngineError
    from main import app, engine_error

    @app.exception_handler(EngineError)
    async def traced_error(request, error):
        print(f"Fixture engine rejection {request.url.path}: {error.code}: {error.message}", flush=True)
        return await engine_error(request, error)

    pipeline.make_detector = fakes.FakePose
    model_delay = max(0.0, float(os.getenv("ENGINE_SMOKE_MODEL_DELAY_S", "0")))

    class FixtureModel(fakes.FakeModel):
        def structured(self, *args, **kwargs):
            if model_delay:
                time.sleep(model_delay)
            return super().structured(*args, **kwargs)

    pipeline.make_model = FixtureModel
    uvicorn.run(app, host="127.0.0.1", port=int(os.getenv("ENGINE_SMOKE_PORT", "18002")))


def get_when_ready(client, url):
    for _ in range(60):
        try:
            if client.get(url).is_success:
                return
        except httpx.TransportError:
            pass
        time.sleep(1)
    raise AssertionError(f"Service did not start: {url}")


def json_response(response, status=200):
    assert response.status_code == status, (response.status_code, response.text[:600])
    return response.json()


def completed(client, job_id, capability):
    path = f"/api/job-status/{job_id}"
    for _ in range(70):
        body = json_response(client.get(path, headers=capability))
        if body["complete"]:
            assert body["state"] == "completed", body.get("error")
            assert body["summary"] and body["video_ready"]
            return
        time.sleep(1)
    raise AssertionError("Analysis did not complete within the smoke test deadline")


def check():
    owner = f"smoke|{uuid.uuid4().hex}"
    token = os.environ["SERVICE_TOKEN"]
    identity = {"x-service-token": token, "x-verified-auth0-id": owner}
    user = f"/api/auth/user/{quote(owner, safe='')}"

    with (
        tempfile.TemporaryDirectory() as temp_dir,
        httpx.Client(base_url="http://127.0.0.1:18000", trust_env=False, timeout=30) as client,
    ):
        get_when_ready(client, "http://127.0.0.1:18002/health")
        if secondary := os.getenv("ENGINE_SMOKE_SECONDARY_URL"):
            get_when_ready(client, f"{secondary}/health")
        get_when_ready(client, "/health")
        json_response(
            client.post(
                "/api/auth/sync",
                json={"sub": owner, "email": f"{uuid.uuid4().hex}@example.com", "email_verified": True},
                headers=identity,
            )
        )
        bearer = json_response(client.get("/api/me/attribution/mint", headers=identity))
        capability = {"x-attribution": bearer["token"]}
        video = fakes.make_video(str(Path(temp_dir) / "training.mp4"))
        with open(video, "rb") as file:
            scan = json_response(
                client.post(
                    "/api/scan-video",
                    files={"video": ("training.mp4", file, "video/mp4")},
                    data={"angle": "side"},
                    headers=capability,
                )
            )
        assert scan["player_count"] >= 2
        started = json_response(
            client.post(
                "/api/analyze-video",
                json={
                    "session_token": scan["session_token"],
                    "video_key": scan["video_key"],
                    "angle": scan["angle"],
                    "player_index": scan["players"][1]["player_index"],
                },
                headers=capability,
            )
        )
        job_id = started["job_id"]
        completed(client, job_id, capability)

        download_path = f"/api/download/{job_id}"
        media = client.get(
            download_path,
            params={"attribution": bearer["token"]},
            headers={"range": "bytes=16-31"},
        )
        assert media.status_code == 206 and len(media.content) == 16
        assert media.headers["content-range"].startswith("bytes 16-31/")
        assert client.get(download_path).status_code == 403

        rerun_path = f"{user}/analyses/{job_id}/reanalyze"
        rerun = json_response(client.post(rerun_path, headers=identity), 202)
        assert rerun["reanalyzed_from_job_id"] == job_id
        completed(client, rerun["job_id"], capability)
        assert client.post(rerun_path, headers=identity).status_code == 429
        json_response(client.delete(f"{user}/analyses/{job_id}", headers=identity))
        assert client.get(download_path, params={"attribution": bearer["token"]}).status_code == 404


if __name__ == "__main__":
    if sys.argv[1:] == ["serve"]:
        serve()
    elif sys.argv[1:] == ["check"]:
        check()
    else:
        raise SystemExit("Usage: python -m tests.academy_media_smoke serve|check")
