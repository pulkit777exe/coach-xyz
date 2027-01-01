"""Decide which candidate moments are real events and how they went.

One model call sees a low-res copy of the video with the athlete boxed and the
candidates numbered. If the model is unavailable the same candidates are kept,
labelled generically, and coaching text is generated from the measurements.
"""

import logging
import math
import os
import tempfile
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any, Literal

from pydantic import BaseModel

from . import (
    config,
    failures,
    llm,
    measure,
    prompts,
    provenance,
    providers,
    sports,
    video,
)
from .errors import Cancelled
from .motion import Candidate
from .sports import KNOWN, Pack
from .track import Track

log = logging.getLogger("engine.judge")


class Rating(BaseModel):
    criterion: str
    rating: Literal[
        "good",
        "needs_work",
        "poor",
        "unclear",
        "not_demonstrated",
        "inconsistent",
        "functional",
        "consistent",
        "unable_to_assess",
        "not_applicable",
    ]


class DrillCard(BaseModel):
    title: str
    why: str = ""
    cue: str = ""
    reps: str = ""
    success_criteria: str = ""


class Verdict(BaseModel):
    candidate: int
    is_event: bool
    event_type: str
    result: str
    ratings: list[Rating]
    feedback: str
    confidence: float
    # Optional analyst annotations. Defaults keep old cached judgements and the
    # rule-based path loadable without a migration.
    tags: list[str] = []
    pressure: str = "unknown"
    # confirmed / rejected / uncertain. ``is_event`` is kept for old clients;
    # the lifecycle state is the research-facing field.
    state: Literal["confirmed", "rejected", "uncertain"] | None = None


class Review(BaseModel):
    sport: str
    events: list[Verdict]
    summary: str
    strengths: list[str]
    focus_areas: list[str]
    priority_drill: str
    tactical_summary: str = ""
    key_insights: list[str] = []
    # Optional structured drills for V2-B. Additive/backward-compatible.
    drill_cards: list[DrillCard] = []


@dataclass
class Judgement:
    source: str  # "model" or "rules"
    sport: str
    verdicts: dict[int, dict] = field(default_factory=dict)  # keyed by candidate index
    summary: str = ""
    strengths: list[str] = field(default_factory=list)
    focus_areas: list[str] = field(default_factory=list)
    priority_drill: str = ""
    tactical_summary: str = ""
    key_insights: list[str] = field(default_factory=list)
    drill_cards: list[dict[str, Any]] = field(default_factory=list)
    model: str | None = None
    reason: str | None = None
    prompt_hash: str | None = None
    judged_at: str | None = None
    failures: list[dict] = field(default_factory=list)


def _windows(track: Track, cands: list[Candidate]) -> list[tuple[float, float]]:
    budget = config.settings.proxy_max_s
    spans: list[tuple[float, float]] = []
    cuts = [float(track.t[i]) for i in track.cut_indices]
    for c in sorted(cands, key=lambda c: -c.strength):
        previous = max((t for t in cuts if t <= c.t), default=0.0)
        following = min((t - 1e-4 for t in cuts if t > c.t), default=float(track.t[-1]))
        a = max(previous, c.t - min(3.0, budget / 2))
        b = min(following, c.t + min(2.5, budget / 2))
        merged: list[tuple[float, float]] = []
        for start, end in sorted([*spans, (a, b)]):
            if merged and start <= merged[-1][1]:
                previous_start, previous_end = merged.pop()
                start, end = previous_start, max(previous_end, end)
            merged.append((start, end))
        if sum(end - start for start, end in merged) <= budget + 1e-6:
            spans = merged
    return spans


def _clean_tags(tags: list[str]) -> list[str]:
    """Short, de-duplicated labels; model text is data, never markup."""
    out, seen = [], set()
    for tag in tags:
        text = " ".join(str(tag).split())[:40]
        key = text.lower()
        if text and key not in seen:
            seen.add(key)
            out.append(text)
    return out[:5]


def _drop_unsupported_ratings(verdicts: dict[int, dict], pack: Pack) -> dict | None:
    """Drop judgements about criteria the pack does not define.

    The VLM is told exactly which criteria it may rate; anything else is not
    evidence for a configured criterion. Those rating entries are removed and
    one ``F10_UNSUPPORTED_OBSERVATION`` failure is recorded — the claim is
    neither scored nor shown as if it were an assessment of the pack.
    """
    known = {c.key for c in pack.criteria}
    unsupported: set[str] = set()
    for verdict in verdicts.values():
        ratings = verdict.get("ratings") or {}
        extra = {key for key in ratings if key not in known}
        if extra:
            unsupported |= extra
            verdict["ratings"] = {
                key: rating for key, rating in ratings.items() if key in known
            }
    if not unsupported:
        return None
    return failures.failure(
        "F10_UNSUPPORTED_OBSERVATION",
        "judge",
        f"model rated criteria that are not in the sport pack: {', '.join(sorted(unsupported))}",
        retryable=False,
        unsupported_criteria=sorted(unsupported),
    ).to_dict()


def _clean(v: Verdict, pack: Pack) -> dict:
    kind = (
        v.event_type
        if v.event_type in pack.event_types
        else ("other" if "other" in pack.event_types else pack.event_types[0])
    )
    result = v.result if v.result in pack.results else "unknown"
    pressure = v.pressure if v.pressure in ("open", "contested", "tight") else "unknown"
    confidence = (
        max(0.0, min(1.0, v.confidence)) if math.isfinite(v.confidence) else 0.0
    )
    if v.state == "uncertain" or (v.state == "confirmed" and not v.is_event):
        state = "uncertain"
    elif not v.is_event or v.state == "rejected":
        state = "rejected"
    elif confidence < 0.5:
        state = "uncertain"
    else:
        state = "confirmed"
    confirmed = state == "confirmed"
    return {
        "is_event": state != "rejected",
        "state": state,
        "type": kind,
        "result": result if confirmed else "unknown",
        "feedback": v.feedback.strip() if confirmed else "",
        "confidence": confidence,
        "ratings": {r.criterion: r.rating for r in v.ratings} if confirmed else {},
        "tags": _clean_tags(v.tags) if confirmed else [],
        "pressure": pressure if confirmed else "unknown",
    }


def rules(
    cands: list[Candidate],
    pack: Pack,
    reason: str,
    failure_list: list[dict] | None = None,
) -> Judgement:
    """Rule-based fallback.

    Candidates are deliberately left in the ``candidate`` state. A motion peak
    is not a confirmed sports action until a deterministic event rule has been
    separately validated, which is not the case here.
    """
    kind = "other" if "other" in pack.event_types else pack.event_types[0]
    verdicts = {
        i: {
            "is_event": True,
            "state": "candidate",
            "type": kind,
            "result": "unknown",
            "feedback": "",
            "confidence": 0.5,
            "ratings": {},
            "tags": [],
            "pressure": "unknown",
        }
        for i in range(len(cands))
    }
    return Judgement(
        source="rules",
        sport=pack.name,
        verdicts=verdicts,
        reason=reason,
        judged_at=datetime.now(UTC).isoformat(),
        failures=list(failure_list or []),
    )


def review(
    track: Track,
    cands: list[Candidate],
    measured: list[dict],
    pack: Pack,
    path: str,
    *,
    sport_known: bool,
    make_llm: Callable[[], providers.LLMProvider] = llm.default,
    workdir: str | None = None,
    cancelled=lambda: None,
) -> Judgement:
    if not cands:
        return rules(cands, pack, "no candidate moments")
    fd, proxy = tempfile.mkstemp(suffix=".mp4", dir=workdir)
    os.close(fd)
    uploaded = None
    model = None
    failure_list: list[dict] = []
    system = prompts.judge_system(pack, sport_known)
    user = ""
    prompt_digest = None
    try:
        model = make_llm()
        marks = [(c.t - 1.0, c.t + 0.8, f"#{n}") for n, c in enumerate(cands, 1)]
        segments = video.build_proxy(
            path,
            proxy,
            box_at=track.box_at,
            marks=marks,
            windows=_windows(track, cands),
            fps=config.settings.proxy_fps,
            cancelled=cancelled,
        )
        moments = []
        shown = set()
        for n, (c, m) in enumerate(zip(cands, measured, strict=True), 1):
            reel = video.to_reel(segments, c.t)
            if reel is None:
                continue
            shown.add(n - 1)
            numbers = [
                f"{r['label']} {r['value']:.0f}°"
                for r in m["criteria"]
                if r["value"] is not None and r.get("state") == "valid"
            ]
            moments.append({"n": n, "time": reel, "measured": numbers})
        user = prompts.judge_prompt(pack, sport_known, moments)
        prompt_digest = provenance.prompt_hash(system, user)
        part, uploaded = model.video_part(proxy, config.settings.proxy_fps)
        used, out = model.structured([part, user], Review, system=system, video=True)
    except llm.Unavailable as exc:
        log.warning("model unavailable, using rules: %s", exc.message)
        failure_list.append(
            failures.failure(
                "F11_VLM_UNAVAILABLE", "judge", exc.message, retryable=True
            ).to_dict()
        )
        return rules(cands, pack, exc.message, failure_list=failure_list)
    except Cancelled:
        raise
    except Exception as exc:
        log.exception("judging failed, using rules")
        if isinstance(exc, (ValueError, TypeError)):
            failure_list.append(
                failures.failure(
                    "F12_INVALID_STRUCTURED_RESPONSE",
                    "judge",
                    f"structured response could not be parsed: {type(exc).__name__}",
                ).to_dict()
            )
        return rules(
            cands,
            pack,
            f"judging failed: {type(exc).__name__}",
            failure_list=failure_list,
        )
    finally:
        if uploaded and model is not None:
            model.drop_file(uploaded)
        if os.path.exists(proxy):
            os.unlink(proxy)

    if not sport_known and out.sport in KNOWN:
        pack = sports.load(out.sport)
    counts = Counter(v.candidate for v in out.events)
    verdicts = {
        v.candidate - 1: _clean(v, pack)
        for v in out.events
        if v.candidate - 1 in shown and counts[v.candidate] == 1
    }
    missing = shown.difference(verdicts)
    unseen = [i for i in range(len(cands)) if i not in shown]
    fallback_type = "other" if "other" in pack.event_types else pack.event_types[0]
    for i in range(len(cands)):
        if i in verdicts:
            continue
        verdicts[i] = {
            "is_event": True,
            "state": "uncertain" if i in shown else "candidate",
            "type": fallback_type,
            "result": "unknown",
            "feedback": (
                "The model did not return a clear verdict for this moment."
                if i in shown
                else "The model review clip did not include this moment. It remains an unreviewed candidate."
            ),
            "confidence": 0.0,
            "ratings": {},
            "tags": [] if i in shown else ["unreviewed"],
            "pressure": "unknown",
        }
    if missing:
        failure_list.append(
            failures.failure(
                "F12_INVALID_STRUCTURED_RESPONSE",
                "judge",
                "model omitted or duplicated verdicts for some shown moments",
                candidate_indices=sorted(missing),
            ).to_dict()
        )
    if unseen:
        unseen_sorted = sorted(unseen)
        unseen_times = []
        for i in unseen_sorted:
            try:
                unseen_times.append(round(float(cands[i].t), 2))
            except Exception:  # noqa: BLE001, S110
                pass
        failure_list.append(
            failures.failure(
                "F07_MISSED_CANDIDATE",
                "judge",
                f"{len(unseen)} of {len(cands)} candidate moment(s) were not shown to the model for review",
                retryable=False,
                unseen_candidates=unseen_sorted,
                unseen_candidate_times=unseen_times,
                unseen_count=len(unseen),
                shown_count=len(shown),
                candidate_count=len(cands),
                partial_review=True,
            ).to_dict()
        )
    unsupported = _drop_unsupported_ratings(verdicts, pack)
    if unsupported:
        failure_list.append(unsupported)
    has_confirmed = any(v["state"] == "confirmed" for v in verdicts.values())
    raw_model_drill_cards = out.drill_cards if has_confirmed else []
    drill_cards = [
        c.model_dump() if hasattr(c, "model_dump") else dict(c)
        for c in raw_model_drill_cards
    ][:4]
    try:
        log.info(
            "drill_cards_telemetry stage=judge source=model sport=%s drill_cards_model_count=%d drill_cards_capped=%d drill_cards_final_count=%d",
            pack.name,
            len(raw_model_drill_cards),
            max(0, len(raw_model_drill_cards) - len(drill_cards)),
            len(drill_cards),
        )
    except Exception:
        log.warning("drill_cards_telemetry_failed stage=judge", exc_info=True)
    return Judgement(
        source="model",
        sport=pack.name,
        verdicts=verdicts,
        summary=out.summary.strip() if has_confirmed else "",
        strengths=out.strengths[:3] if has_confirmed else [],
        focus_areas=out.focus_areas[:3] if has_confirmed else [],
        priority_drill=out.priority_drill.strip() if has_confirmed else "",
        tactical_summary=out.tactical_summary.strip() if has_confirmed else "",
        key_insights=out.key_insights[:4] if has_confirmed else [],
        drill_cards=drill_cards,
        model=used,
        prompt_hash=prompt_digest,
        judged_at=datetime.now(UTC).isoformat(),
        failures=failure_list,
    )


def event_feedback(rows: list[dict], pack: Pack) -> str:
    """Coaching text from measurements alone."""
    bad = measure.deviations(rows)
    if bad:
        crit = next((c for c in pack.criteria if c.key == bad[0]["key"]), None)
        tip = f" Aim for: {crit.look_for}." if crit and crit.look_for else ""
        return f"{measure.describe(bad[0])}.{tip}"
    measured = [
        r
        for r in rows
        if r.get("source") == "pose"
        and r.get("state") == "valid"
        and r.get("value") is not None
    ]
    if any(r.get("score") is not None and r.get("ideal") for r in measured):
        return "The measured criteria with target ranges were within their targets."
    if measured:
        return "Descriptive measurements are available; there is insufficient evidence for a technique assessment."
    return "Not enough of the body was visible here to measure the technique."
