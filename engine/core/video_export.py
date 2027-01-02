"""Idempotent, durable render-only jobs using a completed analysis's evidence."""

from contextlib import ExitStack

from . import artifacts, jobs, render, sports, storage, timeline, video
from .errors import Cancelled, EngineError
from .track import Track


def run(job_id: str, params: dict, reporter) -> dict:
    parent_id = params["export_parent"]
    store = storage.backend()
    work = jobs.work_dir(job_id)
    work.mkdir(parents=True, exist_ok=True)

    def check():
        reporter.check()
        parent = jobs.get(parent_id)
        if not parent or parent["state"] != "completed":
            raise Cancelled()

    with ExitStack() as stack:
        with reporter.stage("prepare"):
            check()
            out = jobs.load_result(parent_id)
            raw = stack.enter_context(store.local_copy(params["video_key"]))
            sha = video.sha256_file(raw)
            if sha != out["provenance"]["manifest"]["video"]["sha256"]:
                raise EngineError(
                    "SOURCE_VIDEO_CHANGED", "The source clip changed.", retryable=False
                )
            source, media = stack.enter_context(
                timeline.canonical_source(raw, video.probe(raw), sha, check)
            )
            track_file = stack.enter_context(
                store.local_copy(artifacts.resolve_key(parent_id, "render-track.npz"))
            )
            track = Track.load(track_file)
            pack = sports.load_for_role(out["sport"], out.get("analysis_role"))
        with reporter.stage("render") as tick:
            path = str(work / "analysis.mp4")
            if out["events"]:
                render.render(
                    source,
                    track,
                    out,
                    pack,
                    path,
                    media,
                    progress=tick,
                    cancelled=check,
                )
            else:
                render.render_empty(
                    source,
                    out,
                    pack,
                    path,
                    media,
                    track=track,
                    progress=tick,
                    cancelled=check,
                )
            check()
            artifacts.publish(job_id, store, "analysis.mp4", path, "video")
    return {"exported": True}


def status(parent_id: str) -> dict:
    parent = jobs.require(parent_id)
    if parent["state"] != "completed":
        return {"state": "unavailable", "available": False}
    if artifacts.exists(parent_id, "analysis.mp4"):
        return {"state": "ready", "available": True}
    child = jobs.get(jobs.export_id(parent_id))
    if child and child["params"].get("export_parent") == parent_id:
        if child["state"] == "completed" and artifacts.exists(
            child["id"], "analysis.mp4"
        ):
            return {"state": "ready", "available": True}
        state = child["state"] if child["state"] != "completed" else "failed"
        return {"state": state, "available": True, "progress": child["progress"]}
    available = artifacts.exists(parent_id, "render-track.npz")
    return {"state": "idle" if available else "unavailable", "available": available}


def enqueue(parent_id: str) -> dict:
    state = status(parent_id)
    if not state["available"] or state["state"] == "ready":
        return state
    child_id = jobs.export_id(parent_id)

    def params():
        jobs.lock_job(parent_id)
        parent = jobs.require(parent_id)
        if parent["state"] != "completed" or not parent["params"].get("video_key"):
            raise EngineError(
                "SOURCE_VIDEO_UNAVAILABLE",
                "Original video is unavailable.",
                retryable=False,
            )
        return {"export_parent": parent_id, "video_key": parent["params"]["video_key"]}

    child = jobs.create(child_id, params)
    if child["params"].get("export_parent") != parent_id:
        raise EngineError(
            "INVALID_REQUEST", "Export identifier collision.", retryable=False
        )
    if child["state"] in ("failed", "cancelled"):
        jobs.retry(child_id)
    return status(parent_id)
