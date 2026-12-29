"""Local two-API, shared-engine capacity probe with synthetic accounts and media."""

import asyncio
import json
import os
import statistics
import time
import uuid
from pathlib import Path
from urllib.parse import urlparse

import httpx

API_URLS = os.getenv(
    "CAPACITY_API_URLS", "http://127.0.0.1:18110,http://127.0.0.1:18111"
).split(",")
SERVICE_TOKEN = os.environ["SERVICE_TOKEN"]
VIDEO_PATH = Path(os.environ["CAPACITY_VIDEO_FILE"])
RUN_ID = os.getenv("CAPACITY_RUN_ID", uuid.uuid4().hex)


def loopback(url: str) -> None:
    if urlparse(url).hostname not in {"localhost", "127.0.0.1", "::1"}:
        raise ValueError("Capacity fixtures require isolated loopback endpoints")


def checked(response, status: int = 200):
    if response.status_code != status:
        raise AssertionError(
            (response.status_code, response.url.path, response.text[:200])
        )
    return response.json()


def percentile(values, fraction):
    ordered = sorted(values)
    return round(ordered[min(len(ordered) - 1, int(len(ordered) * fraction))], 3)


async def prepare(client, ordinal, semaphore, video):
    async with semaphore:
        base = API_URLS[ordinal % len(API_URLS)]
        sub = f"fixture|capacity-{RUN_ID}-{ordinal}"
        identity = {"x-service-token": SERVICE_TOKEN, "x-verified-auth0-id": sub}
        checked(
            await client.post(
                f"{base}/api/auth/sync",
                headers=identity,
                json={
                    "sub": sub,
                    "email": f"capacity-{RUN_ID}-{ordinal}@example.com",
                    "email_verified": True,
                },
            )
        )
        minted = checked(
            await client.get(f"{base}/api/me/attribution/mint", headers=identity)
        )
        headers = {"x-attribution": minted["token"]}
        intent = checked(
            await client.post(
                f"{base}/api/scan-intent",
                headers=headers,
                json={
                    "filename": VIDEO_PATH.name,
                    "mime_type": "video/mp4",
                    "size_bytes": len(video),
                },
            )
        )
        upload = intent["upload"]
        assert upload["mode"] == "presigned", (
            "Shared-storage probe requires a presigned upload"
        )
        loopback(upload["url"])
        stored = await client.post(
            upload["url"],
            data=upload["fields"],
            files={
                "file": (VIDEO_PATH.name, video, "video/mp4"),
            },
        )
        assert stored.is_success, (stored.status_code, stored.text[:200])
        busy_retries = 0
        for delay in (0, 0.75, 1.5, 3, 6):
            await asyncio.sleep(delay)
            response = await client.post(
                f"{base}/api/scan-from-key",
                headers=headers,
                json={
                    "storage_key": intent["key"],
                    "session_token": intent["session_token"],
                    "angle": intent["angle"],
                },
            )
            if (
                response.status_code == 503
                and response.json().get("code") == "QUEUE_UNAVAILABLE"
            ):
                busy_retries += 1
                continue
            scan = checked(response)
            assert scan["players"], "Synthetic fixture must detect at least one athlete"
            return {
                "base": base,
                "headers": headers,
                "scan": scan,
                "ordinal": ordinal,
                "busy_retries": busy_retries,
            }
        raise AssertionError("Scan slot remained unavailable after bounded retries")


async def admit(client, prepared):
    scan = prepared["scan"]
    started = time.monotonic()
    result = checked(
        await client.post(
            f"{prepared['base']}/api/analyze-video",
            headers=prepared["headers"],
            json={
                "session_token": scan["session_token"],
                "video_key": scan["video_key"],
                "angle": scan["angle"],
                "player_index": scan["players"][0]["player_index"],
            },
        )
    )
    return {
        **prepared,
        "id": result["job_id"],
        "admitted": time.monotonic(),
        "admission_s": time.monotonic() - started,
    }


async def finish(client, item):
    deadline = time.monotonic() + 180
    polls = 0
    while time.monotonic() < deadline:
        # Exercise shared read state: alternate status calls between API replicas.
        base = API_URLS[(item["ordinal"] + polls + 1) % len(API_URLS)]
        result = checked(
            await client.get(
                f"{base}/api/job-status/{item['id']}", headers=item["headers"]
            )
        )
        polls += 1
        if result["complete"]:
            assert (
                result["state"] == "completed"
                and result["summary"]
                and result["video_ready"]
            ), result.get("error_code")
            media = await client.get(
                f"{base}/api/download/{item['id']}",
                headers={**item["headers"], "range": "bytes=16-31"},
            )
            assert media.status_code == 206 and len(media.content) == 16, (
                media.status_code,
                len(media.content),
            )
            return {"duration_s": time.monotonic() - item["admitted"], "polls": polls}
        await asyncio.sleep(1)
    raise AssertionError("Capacity job did not complete before deadline")


async def rung(client, first, count, video):
    prepare_start = time.monotonic()
    semaphore = asyncio.Semaphore(4)
    prepared = await asyncio.gather(
        *(prepare(client, first + n, semaphore, video) for n in range(count))
    )
    prepare_seconds = time.monotonic() - prepare_start
    start = time.monotonic()
    admitted = await asyncio.gather(*(admit(client, item) for item in prepared))
    finished = await asyncio.gather(*(finish(client, item) for item in admitted))
    elapsed = time.monotonic() - start
    admissions = [item["admission_s"] for item in admitted]
    durations = [item["duration_s"] for item in finished]
    report = {
        "admissions": count,
        "completed": len(finished),
        "prepare_seconds": round(prepare_seconds, 3),
        "scan_busy_retries": sum(item["busy_retries"] for item in prepared),
        "elapsed_seconds": round(elapsed, 3),
        "admission_p95_seconds": percentile(admissions, 0.95),
        "completion_p50_seconds": round(statistics.median(durations), 3),
        "completion_p95_seconds": percentile(durations, 0.95),
        "completion_max_seconds": round(max(durations), 3),
        "status_polls": sum(item["polls"] for item in finished),
    }
    print(json.dumps(report), flush=True)
    return report


async def main():
    for url in API_URLS:
        loopback(url)
    assert len(API_URLS) >= 2, "Capacity probe requires at least two API replicas"
    video = VIDEO_PATH.read_bytes()
    assert 0 < len(video) <= 150 * 1024 * 1024
    async with httpx.AsyncClient(
        timeout=30, trust_env=False, limits=httpx.Limits(max_connections=60)
    ) as client:
        for url in API_URLS:
            checked(await client.get(f"{url}/health"))
        first = await rung(client, 0, 5, video)
        second = await rung(client, 5, 20, video)
        assert first["completed"] == 5 and second["completed"] == 20
        print(
            "PASS two-replica 5 and 20 admission workload; all 25 results and byte ranges delivered",
            flush=True,
        )


if __name__ == "__main__":
    asyncio.run(main())
