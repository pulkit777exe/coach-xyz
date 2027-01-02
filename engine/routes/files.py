"""Serving result artefacts without letting a caller escape the result prefix."""

import mimetypes
import re

from fastapi.responses import FileResponse, RedirectResponse

from core import artifacts, storage
from core.errors import invalid, not_found

FILE_NAME = re.compile(r"^[A-Za-z0-9_.-]+(/[A-Za-z0-9_.-]+)?$")


def serve(job_id: str, name: str, *, grant: bool = False):
    """Inline a stored result file, or redirect to its presigned URL on S3."""
    if not FILE_NAME.match(name) or ".." in name:
        raise invalid("bad file name")
    try:
        return serve_key(artifacts.resolve_key(job_id, name), name, grant=grant)
    except FileNotFoundError:
        raise not_found("FILE_NOT_FOUND", "File not available.") from None


def serve_key(key: str, name: str, *, grant: bool = False):
    store = storage.backend()
    try:
        kind, target = store.serve(key, expires_in=300) if grant else store.serve(key)
    except FileNotFoundError:
        raise not_found("FILE_NOT_FOUND", "File not available.") from None
    if kind == "url":
        return RedirectResponse(
            target, status_code=302, headers={"Cache-Control": "private, no-store"}
        )
    media = mimetypes.guess_type(name)[0] or "application/octet-stream"
    return FileResponse(
        target,
        media_type=media,
        headers={"Content-Disposition": f'inline; filename="{name.split("/")[-1]}"'},
    )
