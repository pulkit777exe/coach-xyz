import asyncio
import hashlib
import logging
import os
import tempfile
import time
from contextlib import asynccontextmanager

from fastapi import APIRouter, File, Form, Request, UploadFile
from fastapi.responses import JSONResponse

from core import config, db, events, sessions, sports, storage, video
from core.errors import EngineError, invalid
from core.scan_service import (
    build_upload_intent,
    resolve_scan_session,
    run_scan,
    stream_name,
    validate_scan_storage_key,
)

router = APIRouter()
log = logging.getLogger("engine.scan")
CHUNK = 8 << 20


@asynccontextmanager
async def remote_copy(store, key):
    # A remote download must not occupy the ASGI event loop.
    context = store.local_copy(key)
    path = await asyncio.to_thread(context.__enter__)
    try:
        yield path
    finally:
        await asyncio.to_thread(context.__exit__, None, None, None)


async def _scan(
    key: str, path: str, token: str, angle: str, sha: str | None
) -> JSONResponse:
    """HTTP adapter over core scan orchestration."""
    return JSONResponse(await run_scan(key, path, token, angle, sha))


@router.post("/scan")
async def scan(
    video_file: UploadFile = File(alias="video"),  # noqa: B008
    session_token: str | None = Form(default=None),
    angle: str | None = Form(default=None),
    max_upload_bytes: int | None = None,
):
    token, label = resolve_scan_session(session_token, angle)
    key = storage.raw_key(token, label)
    limit = upload_limit(max_upload_bytes)
    fd, tmp = tempfile.mkstemp(suffix=".mp4")
    digest, size, first = hashlib.sha256(), 0, True
    try:
        with os.fdopen(fd, "wb") as f:
            while chunk := await video_file.read(CHUNK):
                if first:
                    first = False
                    if not video.looks_like_video(chunk):
                        raise EngineError(
                            "VIDEO_DECODE_FAILED",
                            "Could not read this video. Try MP4, MOV or WebM.",
                            status=422,
                        )
                size += len(chunk)
                if size > limit:
                    raise EngineError(
                        "FILE_TOO_LARGE",
                        f"File exceeds {limit // (1 << 20)}MB.",
                        status=413,
                    )
                digest.update(chunk)
                f.write(chunk)
        await video_file.close()
        if size == 0:
            raise invalid("Missing video upload")
        store = storage.backend()
        await asyncio.to_thread(store.put, key, tmp)
        async with remote_copy(store, key) as path:
            return await _scan(key, path, token, label, digest.hexdigest())
    finally:
        if os.path.exists(tmp):
            os.unlink(tmp)


def upload_limit(value: object) -> int:
    maximum = config.settings.max_upload_bytes
    if value is None:
        return maximum
    if type(value) is not int or value < 1:
        raise invalid("max_upload_bytes must be a positive integer")
    return min(value, maximum)


@router.post("/upload-intent")
async def upload_intent(request: Request):
    body = await request.json()
    limit = upload_limit(body.get("max_upload_bytes"))
    return await asyncio.to_thread(
        build_upload_intent,
        mime_type=body.get("mime_type"),
        filename=body.get("filename"),
        size_bytes=body.get("size_bytes"),
        session_token=body.get("session_token"),
        angle=body.get("angle"),
        max_upload_bytes=limit,
    )


@router.post("/scan-from-key")
async def scan_from_key(request: Request):
    body = await request.json()
    # The storage key encodes its session/angle. If the client also supplies
    # them, they must agree — prevents scanning/registering a foreign object.
    key, token, label = validate_scan_storage_key(
        body.get("storage_key"),
        session_token=body.get("session_token"),
        angle=body.get("angle"),
    )

    store = storage.backend()
    intent = await asyncio.to_thread(
        db.one, "SELECT max_bytes, expires_at FROM upload_intents WHERE key=?", (key,)
    )
    if not intent or intent["expires_at"] <= time.time():
        raise EngineError(
            "SESSION_EXPIRED",
            "Upload intent expired. Upload your video again.",
            status=404,
        )
    limit = min(intent["max_bytes"], upload_limit(body.get("max_upload_bytes")))
    try:
        size = await asyncio.to_thread(store.size, key)
        if not 1 <= size <= limit:
            raise EngineError(
                "FILE_TOO_LARGE", "Upload exceeds its authorized size.", status=413
            )
        async with remote_copy(store, key) as path:
            if not 1 <= os.path.getsize(path) <= limit:
                raise EngineError(
                    "FILE_TOO_LARGE", "Upload exceeds its authorized size.", status=413
                )

            def valid_media():
                with open(path, "rb") as media_file:
                    return video.looks_like_video(media_file.read(CHUNK))

            if not await asyncio.to_thread(valid_media):
                raise EngineError(
                    "VIDEO_DECODE_FAILED", "Could not read this video.", status=422
                )
            sha = await asyncio.to_thread(video.sha256_file, path)
            response = await _scan(key, path, token, label, sha)
            return response
    except FileNotFoundError:
        raise EngineError(
            "SESSION_EXPIRED",
            "Upload not found in storage. Please upload your video again.",
            status=404,
        ) from None


@router.get("/scan-progress/{token}")
async def scan_progress(token: str, request: Request, angle: str | None = None):
    stream = stream_name(token, sessions.angle_label(angle))
    return events.sse_stream(
        events.follow(stream, disconnected=request.is_disconnected, idle_timeout=300)
    )


@router.get("/sports/{sport}/positions")
def positions(sport: str):
    return {"sport": sport.lower(), "positions": sports.load(sport).positions}
