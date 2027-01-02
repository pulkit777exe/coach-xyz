"""Job API: create, inspect, stream events, cancel/retry, delete.

Legacy `/analyze`, `/status` and `/download` compatibility lives in
`routes/legacy.py`; artefact serving lives in `routes/files.py`.
"""

import asyncio
import time
import uuid

from fastapi import APIRouter, Header, Request
from fastapi.responses import JSONResponse

from core import artifacts, db, events, jobs, video_export
from core.errors import EngineError, not_found
from core.job_params import JobRequest, build_params, source_available

from .files import serve

router = APIRouter()


@router.post("/jobs", status_code=202)
def create_job(req: JobRequest):
    job_id = req.job_id or uuid.uuid4().hex
    return jobs.view(
        jobs.create(job_id, lambda: build_params(req), req.callback_url or "")
    )


@router.get("/jobs/{job_id}")
def get_job(job_id: str):
    return jobs.view(jobs.require(job_id))


@router.get("/jobs/{job_id}/source")
def job_source(job_id: str):
    return {"available": source_available(job_id)}


@router.get("/jobs/{job_id}/export")
def export_status(job_id: str):
    return video_export.status(job_id)


@router.post("/jobs/{job_id}/export", status_code=202)
def request_export(job_id: str):
    return video_export.enqueue(job_id)


@router.get("/jobs/{job_id}/events")
async def job_events(
    job_id: str,
    request: Request,
    after: int = 0,
    last_event_id: str | None = Header(default=None),
):
    await asyncio.to_thread(jobs.require, job_id)
    start = int(last_event_id) if last_event_id and last_event_id.isdigit() else after

    def over() -> bool:
        job = jobs.get(job_id)
        return job is None or job["state"] not in jobs.ACTIVE

    return events.sse_stream(
        events.follow(
            job_id, start, disconnected=request.is_disconnected, finished=over
        )
    )


@router.get("/jobs/{job_id}/result")
def job_result(job_id: str):
    if jobs.require(job_id)["state"] != "completed":
        raise not_found("RESULT_NOT_FOUND", "No result available for this job.")
    return jobs.load_result(job_id)


@router.get("/jobs/{job_id}/artifacts")
def job_artifacts(job_id: str, verify: bool = False):
    jobs.require(job_id)
    if verify:
        return artifacts.verify(job_id)
    return {"artifacts": artifacts.list_for_job(job_id)}


@router.get("/jobs/{job_id}/files/{name:path}")
def job_file(job_id: str, name: str):
    if jobs.require(job_id)["state"] != "completed":
        raise not_found("FILE_NOT_FOUND", "File not available.")
    return serve(job_id, name)


@router.post("/jobs/{job_id}/cancel")
def cancel_job(job_id: str, reserve_missing: bool = False):
    return jobs.view(jobs.cancel(job_id, reserve_missing=reserve_missing))


@router.post("/jobs/{job_id}/retry", status_code=202)
def retry_job(job_id: str):
    job = jobs.require(job_id)
    if job["state"] == "cancelled" and not job["params"]:
        raise EngineError("JOB_CANCELLED", "This analysis was removed.", status=409)
    return jobs.view(jobs.retry(job_id))


@router.delete("/jobs/{job_id}")
def delete_job(job_id: str, preserve_cancellation: bool = False):
    with db.transaction():
        jobs.lock_job(job_id)
        if jobs.require(job_id)["state"] in jobs.ACTIVE:
            raise EngineError(
                "JOB_ACTIVE", "Cancel the job before deleting it.", status=409
            )
        if not jobs.retire_export(job_id):
            error = EngineError(
                "JOB_ACTIVE",
                "Cancelling the active video export.",
                status=409,
                retryable=True,
            )
            return JSONResponse(error.to_dict(), status_code=409)
        artifacts.delete_bytes(job_id)
        artifacts.delete_for_job(job_id)
        db.run("DELETE FROM events WHERE stream=?", (job_id,))
        if preserve_cancellation:
            db.run(
                "UPDATE jobs SET state='cancelled', params='{}', callback_url='', "
                "cancel=1, error=NULL, degraded='[]', finished_at=? WHERE id=?",
                (time.time(), job_id),
            )
        else:
            db.run("DELETE FROM jobs WHERE id=?", (job_id,))
    return {"ok": True}
