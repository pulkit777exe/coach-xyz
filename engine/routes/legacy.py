"""The pre-event API kept for older server builds: blocking analyze, polled
status, and a plain download URL. New callers use `routes/jobs.py`."""

import asyncio

from fastapi import APIRouter, Request
from fastapi.responses import JSONResponse

from core import artifacts, jobs
from core.errors import invalid, not_found
from core.job_params import JobRequest, build_params

from .files import serve, serve_key

router = APIRouter()

LEGACY_STATE = {
    "prepare": ("scanning", 1, "Detecting Players", 15),
    "track": ("scanning", 1, "Detecting Players", 15),
    "candidates": ("analyzing", 3, "Analyzing Technique", 45),
    "judge": ("analyzing", 3, "Analyzing Technique", 45),
    "result": ("analyzing", 3, "Analyzing Technique", 45),
    "render": ("rendering", 5, "Rendering Video", 80),
}


from core.summary_contract import build_summary, legacy_summary  # noqa: F401


def _legacy_state(job: dict) -> tuple[str, int, str, int]:
    state = job["state"]
    if state == "queued":
        return "uploading", 0, "Queued", 0
    if state == "completed":
        return "completed", 6, "Complete", 100
    if state in ("failed", "cancelled"):
        return "failed", -1, "Failed", 0
    legacy, stage, name, floor = LEGACY_STATE.get(job["stage"], LEGACY_STATE["prepare"])
    return legacy, stage, name, max(floor, job["progress"])


@router.post("/analyze")
async def analyze(request: Request):
    """Blocking form of POST /jobs for callers that still wait on the response."""
    body = await request.json()
    job_id = body.get("engine_job_id")
    if not job_id:
        raise invalid("engine_job_id required")
    req = JobRequest(
        job_id=job_id,
        session_token=body.get("session_token"),
        source_job_id=body.get("source_job_id"),
        video_key=body.get("video_key"),
        angle=body.get("requested_angle") or body.get("angle"),
        player_index=body.get("player_index"),
        sport=body.get("sport"),
        render=body.get("render", True),
    )
    existing = await asyncio.to_thread(jobs.get, job_id)
    if existing is None:
        await asyncio.to_thread(jobs.create, job_id, lambda: build_params(req))
    elif existing["state"] == "failed":
        await asyncio.to_thread(jobs.retry, job_id)
    while True:
        job = await asyncio.to_thread(jobs.require, job_id)
        if job["state"] == "completed":
            return {"ok": True}
        if job["state"] == "failed":
            return JSONResponse(job["error"], status_code=500)
        if job["state"] == "cancelled":
            return JSONResponse(
                {
                    "code": "CANCELLED",
                    "message": "Job cancelled.",
                    "layer": "engine",
                    "retryable": False,
                },
                status_code=409,
            )
        await asyncio.sleep(0.5)


@router.get("/status/{job_id}")
def status(job_id: str):
    job = jobs.require(job_id)
    state, stage, name, pct = _legacy_state(job)
    err = job["error"] or (
        {"message": "Job cancelled.", "code": "CANCELLED", "retryable": False}
        if job["state"] == "cancelled"
        else None
    )
    export = jobs.get(jobs.export_id(job_id)) if job["state"] == "completed" else None
    video_ready = job["state"] == "completed" and (
        artifacts.exists(job_id, "analysis.mp4")
        or bool(
            export
            and export["state"] == "completed"
            and artifacts.exists(export["id"], "analysis.mp4")
        )
    )
    return {
        "job_id": job_id,
        "state": state,
        "stage": stage,
        "stage_name": name,
        "progress": pct,
        "complete": job["state"] in ("completed", "failed", "cancelled"),
        "summary": legacy_summary(jobs.load_result(job_id))
        if job["state"] == "completed"
        else None,
        "video_ready": video_ready,
        "error": err["message"] if err else None,
        "error_code": err["code"] if err else None,
        "retryable": err["retryable"] if err else True,
    }


@router.get("/download/{job_id}")
def download(job_id: str, view: str = "annotated", delivery: str = "proxy"):
    job = jobs.require(job_id)
    if job["state"] != "completed":
        raise not_found("FILE_NOT_FOUND", "File not available.")
    if view == "source":
        if artifacts.exists(job_id, "source-playback.mp4"):
            return serve(job_id, "source-playback.mp4", grant=delivery == "direct")
        key = job["params"].get("video_key")
        if not key:
            raise not_found("FILE_NOT_FOUND", "Original video not available.")
        return serve_key(key, "original.mp4", grant=delivery == "direct")
    if view != "annotated":
        raise not_found("FILE_NOT_FOUND", "File not available.")
    if not artifacts.exists(job_id, "analysis.mp4"):
        child = jobs.get(jobs.export_id(job_id))
        if (
            child
            and child["state"] == "completed"
            and child["params"].get("export_parent") == job_id
        ):
            return serve(child["id"], "analysis.mp4", grant=delivery == "direct")
    return serve(job_id, "analysis.mp4", grant=delivery == "direct")
