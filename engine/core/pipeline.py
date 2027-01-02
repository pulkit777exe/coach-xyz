"""prepare -> track -> candidates -> judge -> result -> render -> publish.

The track stage is internal: it finds the moments and measures the action
player. It is not a tracking product. At result time each event is paired with
the nearest opponent, so the video and the results describe the two players who
mattered, not a box following someone for the whole clip.

Each stage reports through events. Tracking and the model's verdicts are
cached by content, so a retry, or the same clip analysed twice, skips straight
past the expensive work.
"""

import json
import logging
import os
import shutil
import time
from collections.abc import Callable
from contextlib import ExitStack, contextmanager
from pathlib import Path

import numpy as np

from . import (
    analysis_cache,
    artifacts,
    checkpoints,
    config,
    events,
    exports,
    failures,
    geometry,
    jobs,
    judge,
    llm,
    matchup,
    measure,
    motion,
    pose,
    provenance,
    providers,
    render,
    result,
    sports,
    stages,
    storage,
    timeline,
    video,
    video_export,
)
from .errors import Cancelled, EngineError
from .judge import Judgement
from .motion import Candidate
from .sports import Pack
from .track import Lock, Track, clean, identity_failures, track_athlete

log = logging.getLogger("engine.pipeline")

# Provider factories are module-level seams: tests replace them with fakes and
# future provider adapters can be selected without touching stage code.
make_detector: Callable[[], providers.PoseDetector] = pose.create
make_model: Callable[[], providers.LLMProvider] = llm.default


class Reporter:
    def __init__(self, job_id: str):
        self.job_id = job_id
        self._last = 0.0

    def check(self) -> None:
        if jobs.is_cancelled(self.job_id):
            raise Cancelled()

    @contextmanager
    def stage(self, name: str, lo: int | None = None, hi: int | None = None):
        spec = stages.get(name)
        if spec is not None:
            lo = spec.start if lo is None else lo
            hi = spec.end if hi is None else hi
        lo = 0 if lo is None else lo
        hi = 100 if hi is None else hi
        version = spec.version if spec is not None else "0"
        jobs.set_stage(self.job_id, name, lo)
        events.emit(
            self.job_id,
            "stage.started",
            {"stage": name, "progress": lo, "version": version},
        )
        began = time.time()

        def tick(fraction: float) -> None:
            now = time.time()
            if now - self._last < 1.0:
                return
            self._last = now
            pct = int(lo + (hi - lo) * max(0.0, min(1.0, fraction)))
            jobs.set_stage(self.job_id, name, pct)
            events.emit(
                self.job_id,
                "stage.progress",
                {"stage": name, "progress": pct},
                webhook=False,
            )

        yield tick
        events.emit(
            self.job_id,
            "stage.completed",
            {
                "stage": name,
                "ms": int((time.time() - began) * 1000),
                "version": version,
            },
        )


_digest = checkpoints.digest


def _publish(job_id: str, store, name: str, path: str, kind: str) -> None:
    artifacts.publish(job_id, store, name, path, kind)


def _load_judgement(path: Path) -> Judgement | None:
    if not path.is_file():
        return None
    try:
        raw = json.loads(path.read_text())
        if not isinstance(raw, dict):
            return None
        verdicts = raw.get("verdicts")
        if not isinstance(verdicts, dict):
            return None
        normalized = {}
        for k, v in verdicts.items():
            try:
                normalized[int(k)] = v
            except Exception:  # noqa: BLE001, S112
                continue
        raw = {**raw, "verdicts": normalized}
        return Judgement(**raw)
    except Exception:
        log.warning("ignoring unreadable judgement cache: %s", path, exc_info=True)
        return None


def _save_judgement(path: Path, j: Judgement) -> None:
    analysis_cache.write(path, lambda temp: temp.write_text(json.dumps(j.__dict__)))


@contextmanager
def _detector():
    """Create a pose detector and always release its resources."""
    detector = make_detector()
    try:
        yield detector
    finally:
        close = getattr(detector, "close", None)
        if callable(close):
            close()


def _read_matchups(path: Path) -> dict[int, dict] | None:
    if not path.is_file():
        return None
    try:
        return {int(k): v for k, v in json.loads(path.read_text()).items()}
    except (OSError, ValueError, TypeError, AttributeError):
        log.warning("ignoring unreadable matchup cache: %s", path, exc_info=True)
        return None


def _matchup_blocks(
    src: str,
    track: Track,
    cands: list[Candidate],
    pack: Pack,
    path: Path,
    progress,
    cancelled,
    ckpt: checkpoints.Checkpoints | None = None,
) -> dict[int, dict]:
    cached = _read_matchups(path)
    if cached is not None:
        if ckpt is not None:
            ckpt.record("matchup", "hit")
        return cached
    try:
        with _detector() as detector:
            found = matchup.analyse(
                src,
                detector,
                track,
                cands,
                pack,
                progress=progress,
                cancelled=cancelled,
            )
    except Cancelled:
        raise
    except Exception:
        log.exception("matchup analysis failed")
        return {}
    if ckpt is not None:
        ckpt.record("matchup", "miss")
    if found:

        def _json_default(o):
            if isinstance(o, np.generic):
                return o.item()
            raise TypeError(
                f"Object of type {o.__class__.__name__} is not JSON serializable"
            )

        analysis_cache.write(
            path, lambda temp: temp.write_text(json.dumps(found, default=_json_default))
        )
    return found


def run(job_id: str, params: dict) -> dict:
    if params.get("export_parent"):
        return video_export.run(job_id, params, Reporter(job_id))
    s = config.settings
    rep = Reporter(job_id)
    store = storage.backend()
    cache = s.data_dir / "cache"
    work = jobs.work_dir(job_id)
    cache.mkdir(parents=True, exist_ok=True)
    ckpt = checkpoints.Checkpoints(cache)
    work.mkdir(parents=True, exist_ok=True)
    degraded: list[str] = []
    failure_list: list[dict] = []

    def degrade(component: str, reason: str) -> None:
        degraded.append(component)
        jobs.degrade(job_id, component, reason)

    with store.local_copy(params["video_key"]) as raw, ExitStack() as stack:
        with rep.stage("prepare"):
            src = raw
            media = video.probe(src)
            sha = video.sha256_file(src)
            if params.get("sha256") and params["sha256"] != sha:
                raise EngineError(
                    "SOURCE_VIDEO_CHANGED",
                    "The uploaded video changed. Please scan the original clip again.",
                    status=409,
                    retryable=False,
                )
            src, media = stack.enter_context(
                timeline.canonical_source(raw, media, sha, rep.check)
            )
            rep.check()

        sport_known = bool(params.get("sport"))
        pack = sports.load_for_role(params.get("sport"), params.get("analysis_role"))

        track_key = ckpt.key(
            "track",
            sha,
            json.dumps(params.get("player"), sort_keys=True),
            s.pose_model,
            provenance.pose_model_manifest()["sha256"],
            provenance.person_model_manifest()["sha256"],
            s.analysis_fps,
            config.PIPELINE_VERSION,
            timeline.VERSION,
            media.timeline_normalized,
        )
        track_file = ckpt.path("track", track_key, ".npz")
        with rep.stage("track") as tick:
            track = None
            if track_file.is_file():
                try:
                    track = Track.load(str(track_file))
                except Exception:
                    log.warning(
                        "ignoring unreadable track cache: %s", track_file, exc_info=True
                    )
                    track = None
            if track is not None:
                ckpt.record("track", "hit")
            if track is None:
                ckpt.record("track", "miss")
                with _detector() as detector:
                    track = track_athlete(
                        src,
                        detector,
                        Lock.from_player(params.get("player")),
                        rate=s.analysis_fps,
                        progress=tick,
                        cancelled=rep.check,
                    )
                track = clean(track)
                analysis_cache.write(track_file, lambda temp: track.save(str(temp)))
            failure_list.extend(
                identity_failures(getattr(track, "identity_events", []))
            )

        with rep.stage("candidates"):
            cands = motion.candidates(track, pack)
            events.emit(
                job_id, "candidates.found", {"count": len(cands)}, webhook=False
            )
            found = np.flatnonzero(track.valid)
            angle_tag = (
                geometry.classify_angle(
                    track.lm[int(found[0])], track.width, track.height
                )
                if len(found)
                else None
            )
            declared_angle = params.get("angle")
            declared_view = (
                None if declared_angle in measure.UNDECLARED_VIEWS else declared_angle
            )
            # Only a declared view qualifies camera-gated measurements.
            research_mode = bool(params.get("research")) or os.environ.get(
                "ENGINE_RESEARCH_MODE", ""
            ).lower() in ("1", "true", "yes")
            detected_angle = angle_tag
            if research_mode:
                effective_angle = declared_view or "primary"
                angle_source = "declared" if declared_view else "default"
            elif declared_view:
                effective_angle = declared_view
                angle_source = "declared"
            else:
                # Undeclared product runs must not present camera-gated
                # criteria as verified measurements.
                effective_angle = None
                angle_source = "detected" if angle_tag else "default"
            measured = [
                measure.measure(
                    track,
                    c.i,
                    c.side,
                    pack,
                    angle=effective_angle,
                    research=research_mode,
                )
                for c in cands
            ]
            rep.check()

        judge_pack_checksums = [pack.checksum]
        if not sport_known:
            judge_pack_checksums.extend(
                sports.load(name).checksum for name in sports.KNOWN
            )
        judge_key = ckpt.key(
            "judge",
            track_key,
            params.get("sport"),
            pack.version,
            ",".join(judge_pack_checksums),
            effective_angle,
            research_mode,
            s.proxy_fps,
            s.proxy_max_s,
            ",".join(s.gemini_models),
            config.PROMPT_VERSION,
            provenance.prompts_source_hash(),
        )
        judge_file = ckpt.path("judge", judge_key, ".json")
        pack_changed_after_judge = False
        with rep.stage("judge"):
            judgement = _load_judgement(judge_file)
            if judgement is not None:
                ckpt.record("judge", "hit")
            if judgement is None:
                ckpt.record("judge", "miss")
                judgement = judge.review(
                    track,
                    cands,
                    measured,
                    pack,
                    src,
                    sport_known=sport_known,
                    make_llm=make_model,
                    workdir=str(work),
                    cancelled=rep.check,
                )
                if judgement.source == "model" and not any(
                    failure["code"] == "F12_INVALID_STRUCTURED_RESPONSE"
                    for failure in judgement.failures
                ):
                    _save_judgement(judge_file, judgement)
            failure_list.extend(judgement.failures)
            if judgement.source == "rules" and cands:
                degrade("llm", judgement.reason or "model unavailable")
                if not any(
                    f.get("code") == "F11_VLM_UNAVAILABLE" for f in failure_list
                ):
                    failure_list.append(
                        failures.failure(
                            "F11_VLM_UNAVAILABLE",
                            "judge",
                            judgement.reason or "model unavailable",
                            retryable=True,
                        ).to_dict()
                    )
                cands = motion.candidates(track, pack, strict=True)
                measured = None
                judgement = judge.rules(cands, pack, judgement.reason or "")
            elif judgement.source == "model" and not sport_known:
                detected = sports.load(judgement.sport)
                if detected.name != pack.name:
                    pack = detected
                    pack_changed_after_judge = True
                    measured = None
            rep.check()

        with rep.stage("result") as tick:
            matchups: dict[int, dict] = {}
            confirmed_cands = [
                c
                for i, c in enumerate(cands)
                if judgement.verdicts.get(i, {}).get("state") == "confirmed"
            ]
            if confirmed_cands:
                matchup_key = ckpt.key(
                    "matchup",
                    track_key,
                    pack.name,
                    pack.version,
                    pack.checksum,
                    ",".join(f"{c.i}:{c.t:.2f}" for c in confirmed_cands),
                )
                matchups = _matchup_blocks(
                    src,
                    track,
                    confirmed_cands,
                    pack,
                    ckpt.path("matchup", matchup_key, ".json"),
                    tick,
                    rep.check,
                    ckpt,
                )
            out = result.build(
                job_id,
                params,
                pack,
                track,
                media,
                cands,
                judgement,
                degraded,
                angle=effective_angle,
                angle_source=angle_source,
                detected_angle=detected_angle,
                video_sha256=sha,
                failures_list=failure_list,
                pack_changed_after_judge=pack_changed_after_judge,
                research_mode=research_mode,
                matchups=matchups,
                measured=measured,
                checkpoints=ckpt.snapshot(),
            )
            # The browser uses the exact canonical clock when the upload needed
            # normalization or a browser-compatible codec. Raw bytes stay intact.
            if media.timeline_normalized:
                playback = work / "source-playback.mp4"
                shutil.copyfile(src, playback)
                _publish(job_id, store, "source-playback.mp4", str(playback), "video")
            # Preserve renderer inputs independently of transient tracking cache.
            # This is a compressed pose checkpoint, not a second copy of the video.
            render_track = work / "render-track.npz"
            track.save(str(render_track))
            _publish(
                job_id, store, "render-track.npz", str(render_track), "render_input"
            )
            out["video_export_available"] = True
            files = exports.write_all(out, str(work))
            overlay = work / "track.json"
            overlay.write_text(json.dumps(track.overlay(), separators=(",", ":")))
            for name, path in files.items():
                _publish(job_id, store, name, path, "export")
            _publish(job_id, store, "track.json", str(overlay), "overlay")
            # Internal boundary: result.ready carries the internal summary shape.
            # Web-facing contract conversion happens at routes/legacy.py via build_summary.
            events.emit(
                job_id,
                "result.ready",
                {
                    "summary": out["summary"],
                    "needs_review": out["needs_review"],
                    "quality": out["quality"],
                },
            )

        if params.get("render", True) and not s.defer_annotated_render:
            if out["events"]:
                with rep.stage("render") as tick:
                    try:
                        video_path = str(work / "analysis.mp4")
                        thumbs = render.render(
                            src,
                            track,
                            out,
                            pack,
                            video_path,
                            media,
                            thumbs_dir=str(work / "thumbs"),
                            progress=tick,
                            cancelled=rep.check,
                        )
                        _publish(job_id, store, "analysis.mp4", video_path, "video")
                        for t in thumbs:
                            _publish(
                                job_id, store, f"thumbs/{Path(t).name}", t, "thumbnail"
                            )
                    except Cancelled:
                        raise
                    except Exception as exc:
                        log.exception("render failed")
                        degrade(
                            "render",
                            exc.message
                            if isinstance(exc, EngineError)
                            else type(exc).__name__,
                        )
            else:
                with rep.stage("render") as tick:
                    issues = (out.get("quality") or {}).get("issues") or []
                    if "no_events" in issues:
                        reason = "No confirmed actions were detected in this clip."
                    elif "no_measurable_events" in issues:
                        reason = (
                            "Actions were found but none could be measured reliably."
                        )
                    else:
                        reason = "No confirmed actions were detected in this clip."
                    try:
                        video_path = str(work / "analysis.mp4")
                        render.render_empty(
                            src,
                            out,
                            pack,
                            video_path,
                            media,
                            reason=reason,
                            track=track,
                            progress=tick,
                            cancelled=rep.check,
                        )
                        _publish(job_id, store, "analysis.mp4", video_path, "video")
                    except Cancelled:
                        raise
                    except Exception as exc:
                        log.exception("empty render failed")
                        degrade(
                            "render",
                            exc.message
                            if isinstance(exc, EngineError)
                            else type(exc).__name__,
                        )

    # Internal boundary: job result summary remains internal shape; web contract
    # is built at the edge (routes/legacy.py: legacy_summary/build_summary).
    return {**out["summary"], "needs_review": out["needs_review"]}
