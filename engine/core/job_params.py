"""Resolve job creation requests into immutable pipeline params.

Separated from HTTP routes so orchestration/param building lives in core while
routes stay thin adapters.

Contract: JobRequest is the public HTTP shape (job metadata like job_id/callback_url
is handled by the route; pipeline params are produced by build_params). The
pipeline also accepts an internal-only `research` param (not exposed here).
"""

from pydantic import BaseModel, Field

from . import sessions, sports
from .errors import EngineError, invalid
from .storage import RAW_KEY


class JobRequest(BaseModel):
    job_id: str | None = Field(
        default=None, max_length=80, pattern=r"^[A-Za-z0-9_.:-]+$"
    )
    session_token: str | None = Field(default=None, max_length=80)
    video_key: str | None = None
    sha256: str | None = None
    angle: str | None = None
    player_index: int | None = None
    sport: str | None = None
    render: bool = True
    callback_url: str | None = None
    meta: dict = Field(default_factory=dict)


def build_params(req: JobRequest) -> dict:
    """Resolve a request into the immutable pipeline params the pipeline runs on.

    Returns only pipeline params (no job_id/callback_url). ``research`` is an
    internal pipeline param and is intentionally not part of the public request.
    """
    requested_angle = sessions.angle_label(req.angle)
    sport = (req.sport or "").lower()
    allowed_sports = set(sports.KNOWN) | {"generic"}
    if sport and sport not in allowed_sports:
        raise invalid(f"sport must be one of {', '.join((*sports.KNOWN, 'generic'))}")

    if req.session_token:
        found = sessions.angle(req.session_token, requested_angle)
        if not found:
            raise EngineError(
                "SESSION_EXPIRED",
                "Session expired. Please upload your video again.",
                status=404,
            )
        angle, entry = found
        player = None
        if req.player_index is not None:
            player = next(
                (p for p in entry["players"] if p["player_index"] == req.player_index),
                None,
            )
            if player is None:
                raise invalid("player_index was not found in this scan")
        return {
            "angle": angle,
            "sport": sport,
            "render": req.render,
            "meta": req.meta,
            "player": player,
            "video_key": entry["video_key"],
            "sha256": entry.get("sha256"),
        }

    if isinstance(req.video_key, str):
        match = RAW_KEY.match(req.video_key)
        if not match:
            raise invalid("session_token or an upload key is required")
        # Direct key use: only allow a key that is registered in its own session
        # (prevents analyzing an arbitrary/foreign storage object by id).
        key_token, key_angle = match.group("token"), match.group("angle")
        found = sessions.angle(key_token, key_angle)
        if not found or found[1].get("video_key") != req.video_key:
            raise EngineError(
                "SESSION_EXPIRED",
                "Upload not found for this session. Please upload your video again.",
                status=404,
            )
        angle, entry = found
        return {
            "angle": angle,
            "sport": sport,
            "render": req.render,
            "meta": req.meta,
            "player": None,
            "video_key": entry["video_key"],
            "sha256": req.sha256 or entry.get("sha256"),
        }

    raise invalid("session_token or an upload key is required")
