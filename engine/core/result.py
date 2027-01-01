"""Combine track, evidence and verdicts into the result the server stores."""

from __future__ import annotations

import logging
from collections import Counter
from datetime import UTC, datetime

import numpy as np

from . import (
    config,
    evidence,
    failures,
    judge,
    measure,
    metrics,
    movement,
    performance,
    provenance,
)
from . import (
    quality as quality_policy,
)
from .judge import Judgement
from .motion import Candidate
from .sports import Pack
from .summary_contract import SUMMARY_SCHEMA_VERSION as SCHEMA_VERSION
from .track import Track

log = logging.getLogger("engine.result")


def _band(conf: float) -> str:
    return "high" if conf >= 0.75 else "moderate" if conf >= 0.5 else "needs_review"


def _severity(score: float | None) -> str:
    if score is None:
        return "medium"
    return "low" if score >= 8 else "medium" if score >= 5 else "high"


def _event_state(verdict: dict | None) -> str:
    verdict = verdict if isinstance(verdict, dict) else {}
    state = verdict.get("state")
    if state in ("candidate", "confirmed", "rejected", "uncertain"):
        return state
    if "is_event" in verdict:
        return "confirmed" if verdict.get("is_event") else "rejected"
    # No verdict recorded for a candidate: treat as unreviewed rather than
    # inferring a confirmed/rejected review outcome.
    return "candidate"


def _events(
    job_id: str,
    track: Track,
    cands: list[Candidate],
    judgement: Judgement,
    pack: Pack,
    angle: str | None,
    matchups: dict[int, dict] | None = None,
    research_mode: bool = False,
    measured: list[dict] | None = None,
) -> list[dict]:
    events = []
    for i, c in enumerate(cands):
        verdict = judgement.verdicts.get(i)
        if not isinstance(verdict, dict):
            continue
        is_event = verdict.get("is_event")
        state = _event_state(verdict)
        if is_event is not True or state == "rejected":
            continue
        pre = measured[i] if measured is not None and i < len(measured) else None
        rows = pre.get("criteria") if isinstance(pre, dict) else None
        if not isinstance(rows, list):
            rows = measure.measure(
                track, c.i, c.side, pack, angle=angle, research=research_mode
            )["criteria"]
        ratings = verdict.get("ratings")
        measure.apply_ratings(rows, ratings if isinstance(ratings, dict) else {})
        detail = measure.combine_detail(rows)
        score, coverage = detail["value"], detail["coverage"]
        k = len(events) + 1
        try:
            pose_conf = float(track.conf[c.i])
        except Exception:  # noqa: BLE001
            pose_conf = 0.0
        if not np.isfinite(pose_conf):
            pose_conf = 0.0
        if judgement.source == "rules":
            confidence = pose_conf
        else:
            try:
                vconf = float(verdict.get("confidence"))
            except Exception:  # noqa: BLE001
                vconf = 0.0
            if not np.isfinite(vconf):
                vconf = 0.0
            confidence = min(pose_conf, vconf)
        source = "measured" if score is not None else None
        event_metrics = metrics.event_metrics(track, c.i, c.side, pack)
        matchup = (matchups or {}).get(c.i)
        if isinstance(matchup, dict) and isinstance(matchup.get("primary"), dict):
            primary = matchup.get("primary") or {}
            tracked = primary.get("tracked")
            # Reuse tracked-athlete metrics only when the matchup primary is that athlete.
            if tracked is None or tracked is True:
                matchup = {
                    **matchup,
                    "primary": {**primary, "metrics": event_metrics},
                }
        confidence_label = "pose" if judgement.source == "rules" else "event"
        if score is not None and np.isfinite(float(score)):
            score = float(score)
        else:
            score = None
        if score is None:
            confidence_label = "tracking"
        feedback = verdict.get("feedback")
        if feedback is None or not isinstance(feedback, str):
            feedback = ""
        tags_raw = verdict.get("tags")
        tags = (
            [str(t) for t in tags_raw if t is not None]
            if isinstance(tags_raw, (list, tuple))
            else []
        )
        pressure = verdict.get("pressure")
        if not isinstance(pressure, str):
            pressure = "unknown"
        ev_type = verdict.get("type")
        ev_type = (
            ev_type
            if isinstance(ev_type, str) and ev_type
            else ("other" if "other" in pack.event_types else pack.event_types[0])
        )
        ev_result = verdict.get("result")
        ev_result = ev_result if isinstance(ev_result, str) and ev_result else "unknown"
        try:
            t_val = float(c.t)
        except Exception:  # noqa: BLE001
            t_val = 0.0
        if not np.isfinite(t_val):
            t_val = 0.0
        t_val = round(t_val, 2)
        events.append(
            {
                "id": f"{job_id}:e{k}",
                "index": k,
                "type": ev_type,
                "t": t_val,
                "side": c.side,
                "result": ev_result,
                "score": score,
                "score_source": source,
                "coverage": coverage,
                "coverage_detail": detail,
                "event_state": state,
                "confirmed": state == "confirmed",
                "feedback": feedback or judge.event_feedback(rows, pack),
                "confidence": round(float(confidence), 2),
                "confidence_kind": confidence_label,
                "pose_confidence": round(float(pose_conf), 2),
                "tags": tags,
                "pressure": pressure,
                "measurements": rows,
                "metrics": event_metrics,
                "matchup": matchup,
            }
        )
    return events


def _consistency(events: list[dict]) -> list[dict]:
    by_key: dict[str, list[float]] = {}
    meta: dict[str, dict] = {}
    for event in events:
        for row in event["measurements"]:
            if (
                evidence.is_scorable(row.get("source"), row.get("state"))
                and row["value"] is not None
            ):
                by_key.setdefault(row["key"], []).append(row["value"])
                meta[row["key"]] = row
    out = []
    for key, vals in by_key.items():
        if len(vals) >= 3:
            out.append(
                {
                    "key": key,
                    "label": meta[key]["label"],
                    "n": len(vals),
                    "mean": round(float(np.mean(vals)), 1),
                    "sd": round(float(np.std(vals)), 1),
                    "ideal": meta[key]["ideal"],
                }
            )
    return out


def _findings(
    events: list[dict], track: Track, fps: float, pack: Pack, provenance_block: dict
) -> list[dict]:
    out = []
    for event in events:
        try:
            t = float(event.get("t"))
        except Exception:  # noqa: BLE001
            t = 0.0
        if not np.isfinite(t):
            t = 0.0
        try:
            near = np.flatnonzero(track.valid & (np.abs(track.t - t) <= 0.5))
            frames = [round(float(track.t[j]) * fps) for j in near]
        except Exception:  # noqa: BLE001
            frames = []
        try:
            conf = float(event.get("confidence"))
        except Exception:  # noqa: BLE001
            conf = 0.0
        if not np.isfinite(conf):
            conf = 0.0
        band = _band(conf)
        confirmed = bool(event.get("confirmed"))
        try:
            dur = float(getattr(pack, "display_s", 0.0) or 0.0)
        except Exception:  # noqa: BLE001
            dur = 0.0
        if not np.isfinite(dur) or dur < 0:
            dur = 0.0
        out.append(
            {
                "id": event.get("id"),
                "category": event.get("type"),
                "start_ms": int(round(t * 1000)),  # noqa: RUF046
                "end_ms": int(round((t + dur) * 1000)),  # noqa: RUF046
                "confidence": conf,
                "confidence_band": band,
                "severity": _severity(event["score"]),
                "observation": event["feedback"],
                "feedback": event["feedback"],
                "form_score": event["score"],
                "evidence_frames": frames,
                "measured_at_timestamp": event["t"],
                "model_versions": provenance_block,
                "event_state": event.get("event_state"),
                "confirmed": confirmed,
                "review_state": "needs_review"
                if not confirmed or band == "needs_review" or len(frames) < 3
                else "auto",
            }
        )
    return out


def _session_text(
    events: list[dict],
    stats: dict,
    pack: Pack,
    judgement: Judgement,
    session_metrics: list[dict],
    professional: dict,
) -> dict:
    """Model-written summary when there is one, otherwise a short factual one from the numbers."""
    scored: dict[str, list[float]] = {}
    for event in events:
        for row in event["measurements"]:
            if row["score"] is not None and evidence.is_scorable(
                row.get("source"), row.get("state")
            ):
                scored.setdefault(row["key"], []).append(row["score"])
    means = {k: float(np.mean(v)) for k, v in scored.items()}
    label = {c.key: c.label for c in pack.criteria}
    drills = {c.key: c.drill for c in pack.criteria}
    strong = [
        label[k] for k, m in sorted(means.items(), key=lambda x: -x[1]) if m >= 0.85
    ][:3]
    weak = [k for k, m in sorted(means.items(), key=lambda x: x[1]) if m < 0.75][:3]

    fallback_text, fallback_insights = performance.fallback_insights(
        pack, stats, professional
    )
    model_text = judgement.summary.strip()
    if model_text:
        text = model_text
    else:
        text = fallback_text
        kpis = [
            f"{m['label'].lower()} {m['value']} {m['unit']}".strip()
            for m in session_metrics
            if m.get("kind") == "metric"
        ][:2]
        if kpis:
            text += " Measured: " + ", ".join(kpis) + "."
        pressure = next(
            (m for m in session_metrics if m.get("key") == "opponent_distance"), None
        )
        if pressure:
            text += (
                f" {pack.opponent_role} distance averaged {pressure['value']} "
                "torso lengths."
            )

    tactical_summary = judgement.tactical_summary.strip()
    if not tactical_summary:
        # Avoid duplicating the fallback session summary in the pure-fallback case.
        tactical_summary = "" if not model_text else fallback_text
    priority_drill = judgement.priority_drill or (
        drills.get(weak[0], "") if weak else ""
    )
    drill_cards = [
        c
        for c in (getattr(judgement, "drill_cards", None) or [])
        if isinstance(c, dict)
    ]
    if not drill_cards and priority_drill:
        why = (judgement.focus_areas or [label[k] for k in weak] or [None])[0]
        drill_cards = [
            {
                "title": priority_drill,
                "why": why,
                "cue": None,
                "reps": None,
                "success_criteria": None,
            }
        ]
    return {
        "text": text,
        "strengths": judgement.strengths or strong,
        "focus_areas": judgement.focus_areas or [label[k] for k in weak],
        "priority_drill": priority_drill,
        "drill_cards": drill_cards[:4],
        "tactical_summary": tactical_summary,
        "key_insights": judgement.key_insights or fallback_insights,
    }


def _composite(events: list[dict], avg: float | None) -> dict:
    scored = [e for e in events if e["score"] is not None]
    considered = [
        e
        for e in events
        if float((e.get("coverage_detail") or {}).get("applicable_weight", 0) or 0) > 0
    ]
    coverages = [float(e["coverage"]) for e in considered] or [
        float(e["coverage"]) for e in events
    ]
    reason = None
    if avg is None:
        if events and not considered:
            reason = "no applicable measurable criteria"
        else:
            reason = "insufficient valid measured criteria"
    return {
        "value": avg,
        "scale": "0-10",
        "status": "experimental_unvalidated" if avg is not None else "not_available",
        "validated": False,
        "method": "weighted_ideal_ranges_v1",
        "coverage": round(float(np.mean(coverages)), 2) if coverages else None,
        "minimum_coverage": measure.MIN_MEASURED_COVERAGE,
        "scored_events": len(scored),
        "considered_events": len(considered) or len(events),
        "excluded_from_research": True,
        "reason": reason,
    }


def _event_detection(
    cands: list[Candidate],
    judgement: Judgement,
    failures_list: list[dict] | None = None,
) -> dict:
    states = Counter(_event_state(judgement.verdicts.get(i)) for i in range(len(cands)))
    n_cands = len(cands)
    unseen_set: set[int] = set()
    unseen_time_pairs: dict[int, float] = {}
    for f in failures_list or []:
        if not isinstance(f, dict):
            continue
        if f.get("code") != "F07_MISSED_CANDIDATE":
            continue
        detail = f.get("detail")
        detail = detail if isinstance(detail, dict) else {}
        raw = detail.get("unseen_candidates") or []
        if isinstance(raw, list):
            for i in raw:
                if isinstance(i, bool):
                    continue
                try:
                    idx = int(i)
                except Exception:  # noqa: BLE001, S112
                    continue
                if 0 <= idx < n_cands:
                    unseen_set.add(idx)
        raw_t = detail.get("unseen_candidate_times") or []
        if isinstance(raw_t, list):
            for idx, t in zip(sorted(unseen_set), raw_t):
                # best-effort positional pairing is ambiguous across records;
                # prefer deriving times from candidate indices below.
                try:
                    ft = round(float(t), 2)
                except Exception:  # noqa: BLE001, S112
                    continue
                if idx not in unseen_time_pairs:
                    unseen_time_pairs[idx] = ft
    # Infer unseen from verdicts that are explicitly unreviewed candidates (kept
    # unreviewed by judge) to stay accurate when F07 details are missing/mixed.
    for i, c in enumerate(cands):
        v = judgement.verdicts.get(i) or {}
        state = _event_state(v)
        tags = {str(t).lower() for t in (v.get("tags") or [])}
        feedback = str(v.get("feedback") or "").lower()
        if state == "candidate" and (
            "unreviewed" in tags or "not shown in the model review" in feedback
        ):
            unseen_set.add(i)
    unseen = sorted(i for i in unseen_set if 0 <= i < n_cands)
    unseen_times = [round(float(cands[i].t), 2) for i in unseen]
    uncertain_or_candidate_states = states.get("candidate", 0) + states.get(
        "uncertain", 0
    )
    partial = bool(unseen) or uncertain_or_candidate_states > 0
    reviewed_states = states.get("confirmed", 0) + states.get("rejected", 0)
    out = {
        "method": "motion_peak_plus_model_review"
        if judgement.source == "model"
        else "motion_peak_rules",
        "candidate_count": n_cands,
        "confirmed": states.get("confirmed", 0),
        "uncertain": states.get("uncertain", 0),
        "rejected": states.get("rejected", 0),
        "candidate": states.get("candidate", 0),
        "validation_status": "unvalidated",
        "note": "motion peaks are candidates until an independently validated event rule or model confirms them",
    }
    if unseen:
        out["unseen_candidates"] = unseen
        out["unseen_candidate_count"] = len(unseen)
        if unseen_times:
            out["unseen_candidate_times"] = unseen_times
    verdict_states = [_event_state(judgement.verdicts.get(i)) for i in range(n_cands)]
    out["partial_review"] = partial
    out["review_complete"] = (
        not partial
        and n_cands > 0
        and reviewed_states == n_cands
        and all(s in ("confirmed", "rejected") for s in verdict_states)
    )
    return out


def _criteria_registry(pack: Pack) -> list[dict]:
    """Paper -> pack -> measurement traceability for every configured criterion."""
    paper = {
        c.get("criterion_id"): c for c in pack.paper_criteria if c.get("criterion_id")
    }
    registry = []
    for c in pack.criteria:
        entry = paper.get(c.criterion_id or "")
        registry.append(
            {
                "criterion_id": c.criterion_id or c.key,
                "engine_key": c.key,
                "label": c.label,
                "evidence_type": c.evidence_type,
                "validation_status": c.validation_status,
                "measurement_type": c.measurement_type,
                "calibration": c.calibration,
                "allowed_views": list(c.allowed_views or ()),
                "phase_scope": list(c.phase_scope),
                "required_landmarks": list(c.required_landmarks),
                "required_objects": list(c.required_objects),
                "quality_gate": c.quality_gate,
                "implementation": (entry or {}).get("implementation", "engine_only"),
                "paper_definition": (entry or {}).get("definition"),
                "implementation_note": c.implementation_note,
                "abstention_states": list(c.abstention_states),
            }
        )
    implemented = {c.criterion_id for c in pack.criteria if c.criterion_id}
    for cid, entry in paper.items():
        if cid not in implemented:
            registry.append(
                {
                    "criterion_id": cid,
                    "engine_key": None,
                    "label": entry.get("definition"),
                    "evidence_type": entry.get("evidence_class"),
                    "validation_status": "proposed",
                    "implementation": entry.get("implementation", "not_implemented"),
                    "paper_definition": entry.get("definition"),
                    "implementation_note": entry.get("note", ""),
                }
            )
    return registry


def build(
    job_id: str,
    params: dict,
    pack: Pack,
    track: Track,
    media,
    cands: list[Candidate],
    judgement: Judgement,
    degraded: list[str],
    angle: str | None = None,
    angle_source: str = "unknown",
    video_sha256: str | None = None,
    failures_list: list[dict] | None = None,
    pack_changed_after_judge: bool = False,
    matchups: dict[int, dict] | None = None,
    research_mode: bool = False,
    detected_angle: str | None = None,
    measured: list[dict] | None = None,
    checkpoints: dict[str, str] | None = None,
) -> dict:
    failures_list = list(failures_list or [])
    angle = angle or params.get("angle")
    old_provenance = {
        "engine": config.ENGINE_VERSION,
        "pipeline": config.PIPELINE_VERSION,
        "prompt": config.PROMPT_VERSION,
        "sport_pack": pack.version,
        "judged_by": judgement.source,
        "model": judgement.model,
        "pose_model": config.settings.pose_model,
        "analyzed_at": datetime.now(UTC).isoformat(),
        "judged_at": judgement.judged_at,
        "prompt_hash": judgement.prompt_hash,
        "video_sha256": video_sha256,
        "angle_source": angle_source,
        "pack_changed_after_judge": pack_changed_after_judge,
    }
    manifest = provenance.build(
        pack=pack,
        media=media,
        video_sha256=video_sha256,
        judgement=judgement,
        angle=angle,
        angle_source=angle_source,
        detected_angle=detected_angle,
        pack_changed_after_judge=pack_changed_after_judge,
        research_mode=research_mode,
        checkpoints=checkpoints,
        preprocessing={
            "analysis_fps": config.settings.analysis_fps,
            "proxy_fps": config.settings.proxy_fps,
            "proxy_max_s": config.settings.proxy_max_s,
            "smoothing": "3-tap visibility-weighted, 0.8 s gap bridge",
        },
    )
    manifest["models"]["person_detector"]["used"] = track.body_localized_samples > 0
    provenance_block = {
        **old_provenance,
        "manifest": manifest,
        "sport_pack_manifest": manifest["sport_pack"],
    }

    events = _events(
        job_id,
        track,
        cands,
        judgement,
        pack,
        angle,
        matchups,
        research_mode=research_mode,
        measured=measured,
    )
    confirmed_events = [e for e in events if e.get("event_state") == "confirmed"]
    scored = [e["score"] for e in confirmed_events if e["score"] is not None]
    made = sum(e["result"] in pack.positive for e in confirmed_events)
    missed = sum(e["result"] in pack.negative for e in confirmed_events)
    avg = round(float(np.mean(scored)), 1) if scored else None
    if track.observed_mask.any():
        try:
            mean_conf = float(track.conf[track.observed_mask].mean())
        except Exception:  # noqa: BLE001
            mean_conf = 0.0
    else:
        mean_conf = 0.0
    if not np.isfinite(mean_conf):
        mean_conf = 0.0
    if confirmed_events:
        try:
            event_conf = float(np.mean([e["confidence"] for e in confirmed_events]))
        except Exception:  # noqa: BLE001
            event_conf = mean_conf
    else:
        event_conf = mean_conf
    if not np.isfinite(event_conf):
        event_conf = mean_conf if np.isfinite(mean_conf) else 0.0
    decisive = made + missed
    stats = {
        "events": len(confirmed_events),
        "made": made,
        "missed": missed,
        "average_score": avg,
        "success_rate": round(100 * made / decisive, 1) if decisive else None,
        "confidence": round(float(event_conf), 2),
        "confidence_kind": "event" if confirmed_events else "tracking",
        "pose_confidence": round(float(mean_conf), 2),
    }
    consistency = _consistency(confirmed_events)
    session_metrics = metrics.session_metrics(
        track, confirmed_events, pack
    ) + metrics.matchup_metrics(confirmed_events, pack)
    if params.get("analysis_role"):
        session_metrics += metrics.observed_role_metrics(track, pack)
    professional = performance.build(
        pack, confirmed_events, session_metrics, consistency, stats
    )
    text = _session_text(
        confirmed_events, stats, pack, judgement, session_metrics, professional
    )
    if params.get("analysis_role") and not confirmed_events:
        observed = [
            metric
            for metric in session_metrics
            if metric["key"].startswith("observed_")
        ]
        text["text"] = (
            f"Selected focus: {pack.primary_role}. No role-specific action was confirmed."
        )
        if observed:
            text["text"] += (
                " Visible pose samples provide descriptive movement measurements."
            )
            action = pack.event_types[0].replace("_", " ")
            text["focus_areas"] = [
                "Review the selected movement with a coach before drawing a technique conclusion."
            ]
            text["priority_drill"] = f"Controlled {action} practice"
            text["drill_cards"] = [
                {
                    "title": text["priority_drill"],
                    "why": "A general role-based practice suggestion; no technique fault was established by this clip.",
                    "cue": "Repeat the movement at a comfortable pace and keep the full body visible.",
                    "reps": "3 controlled repetitions",
                    "success_criteria": "Coach can see and compare the complete movement in each repetition.",
                }
            ]
        else:
            text["focus_areas"] = [
                "Capture the selected player closer, with the full body in frame."
            ]

    try:
        raw_drill_cards = getattr(judgement, "drill_cards", None) or []
        if not isinstance(raw_drill_cards, list):
            raw_drill_cards = []
        model_count = len(raw_drill_cards)
        valid_model_cards = [c for c in raw_drill_cards if isinstance(c, dict)]
        invalid_dropped = model_count - len(valid_model_cards)
        final_cards = text.get("drill_cards") if isinstance(text, dict) else []
        if not isinstance(final_cards, list):
            final_cards = []
        final_count = len(final_cards)
        fallback_synthesized = len(valid_model_cards) == 0 and final_count > 0
        has_structured_fields = any(
            isinstance(c, dict)
            and any(
                isinstance(c.get(f), str) and c.get(f).strip()
                for f in ("why", "cue", "reps", "success_criteria")
            )
            for c in final_cards
        )
        log.info(
            "drill_cards_telemetry job_id=%s source=%s drill_cards_model_count=%d drill_cards_invalid_dropped=%d drill_cards_fallback_synthesized=%s drill_cards_final_count=%d has_structured_fields=%s",
            job_id,
            getattr(judgement, "source", None),
            model_count,
            invalid_dropped,
            fallback_synthesized,
            final_count,
            has_structured_fields,
        )
    except Exception:
        log.warning("drill_cards_telemetry_failed job_id=%s", job_id, exc_info=True)
    findings = _findings(events, track, media.fps, pack, provenance_block)
    composite = _composite(confirmed_events, avg)
    event_detection = _event_detection(cands, judgement, failures_list)

    issues = []
    view_rows = [
        row
        for event in events
        for row in event["measurements"]
        if row.get("view_verified") is False
    ]
    if view_rows:
        affected = sorted({row["criterion_id"] for row in view_rows})
        view_state = (
            "invalid_view"
            if angle not in measure.UNDECLARED_VIEWS
            else "view_unverified"
        )
        issues.append(view_state)
        failures_list.append(
            failures.failure(
                "F05_UNSUITABLE_VIEW",
                "measure",
                "camera view is undeclared or unsuitable for one or more criteria",
                view_state=view_state,
                effective_angle=angle,
                detected_angle=detected_angle,
                affected_criteria=affected[:8],
            ).to_dict()
        )
    selected = params.get("player") or {}
    visible = np.flatnonzero(track.observed_mask)
    if (
        selected
        and len(visible)
        and (track.t[visible[0]] > 1 or track.t[visible[-1]] < media.duration - 1)
    ):
        issues.append("subject_interval_limited")
    if getattr(track, "camera_cuts", 0) > 0:
        issues.append("camera_cut_detected")
    if track.coverage < quality_policy.MIN_TRACK_COVERAGE:
        issues.append("low_track_coverage")
        failures_list.append(
            failures.failure(
                "F13_INSUFFICIENT_COVERAGE",
                "track",
                "athlete track coverage was below the minimum confidence threshold",
                coverage=round(track.coverage, 2),
                minimum_coverage=quality_policy.MIN_TRACK_COVERAGE,
            ).to_dict()
        )
    if track.valid.any() and mean_conf < quality_policy.MIN_POSE_CONFIDENCE:
        issues.append("low_pose_confidence")
        failures_list.append(
            failures.failure(
                "F13_INSUFFICIENT_COVERAGE",
                "track",
                "mean pose confidence was too low for reliable measurements",
                mean_confidence=round(mean_conf, 2),
                minimum_confidence=quality_policy.MIN_POSE_CONFIDENCE,
            ).to_dict()
        )
    heights = track.box[track.valid, 3] - track.box[track.valid, 1]
    valid_heights = heights[np.isfinite(heights) & (heights > 0)]
    median_height = float(np.median(valid_heights)) if len(valid_heights) else None
    if median_height is not None and median_height < measure.MIN_SUBJECT_HEIGHT_PX:
        issues.append("small_athlete_in_frame")
        failures_list.append(
            failures.failure(
                "F13_INSUFFICIENT_COVERAGE",
                "measure",
                "The selected athlete occupies too few original pixels for reliable joint measurements.",
                median_height_px=round(median_height, 1),
            ).to_dict()
        )
    if not events:
        issues.append("no_events")
    if (
        confirmed_events
        and not scored
        and any(c.ideal is not None for c in pack.criteria)
    ):
        issues.append("no_measurable_events")
        issues.append("insufficient_measurement_coverage")
        failures_list.append(
            failures.failure(
                "F13_INSUFFICIENT_COVERAGE",
                "measure",
                "no confirmed events reached the minimum measurement coverage",
                confirmed_events=len(confirmed_events),
            ).to_dict()
        )
    if (
        composite.get("coverage") is not None
        and any(c.ideal is not None for c in pack.criteria)
        and composite["coverage"] < measure.MIN_MEASURED_COVERAGE
    ):
        issues.append("insufficient_measurement_coverage")
        failures_list.append(
            failures.failure(
                "F13_INSUFFICIENT_COVERAGE",
                "result",
                "session composite coverage was below the minimum threshold",
                coverage=composite["coverage"],
                minimum_coverage=measure.MIN_MEASURED_COVERAGE,
                reason=composite.get("reason"),
            ).to_dict()
        )
    if any(e.get("event_state") != "confirmed" for e in events):
        issues.append("unconfirmed_candidate_events")
    if event_detection.get("partial_review"):
        issues.append("partial_review")
    # dedupe failure codes+stage+message
    deduped, seen = [], set()
    for f in failures_list:
        key = (f.get("code"), f.get("stage"), f.get("message"))
        if key in seen:
            continue
        seen.add(key)
        deduped.append(f)
    failures_list = deduped
    issues = list(dict.fromkeys(issues))
    quality = {
        "passed": not issues,
        "issues": issues,
        "needs_review": bool(issues),
        "partial_review": bool(event_detection.get("partial_review")),
        "abstained": bool(issues),
        "thresholds": quality_policy.thresholds(),
    }
    return {
        "schema_version": SCHEMA_VERSION,
        "job_id": job_id,
        "sport": pack.name,
        "analysis_role": params.get("analysis_role"),
        "action_id": pack.action_id or None,
        "sport_pack_version": pack.pack_version or str(pack.version),
        "job_status": failures.status_for("completed", degraded, failures_list),
        "angle": angle or params.get("angle"),
        "angle_source": angle_source,
        "detected_angle": detected_angle,
        "research_mode": bool(research_mode),
        "aggregation": pack.aggregation,
        "fallback_policy": pack.fallback or None,
        "video": {
            "duration": round(media.duration, 2),
            "fps": round(media.fps, 2),
            "width": track.width,
            "height": track.height,
            "codec": getattr(media, "codec", "") or None,
            "sha256": video_sha256,
        },
        "athlete": {
            "track_coverage": round(track.coverage, 2),
            "body_localized_samples": track.body_localized_samples,
            "display_coverage": round(float(track.valid.mean()), 2)
            if len(track.t)
            else 0.0,
            "mean_confidence": round(mean_conf, 2),
            "median_height_px": round(median_height, 1)
            if median_height is not None
            else None,
            "longest_gap_s": round(track.longest_gap_s, 2),
            "camera_cuts": int(getattr(track, "camera_cuts", 0)),
        },
        "movement_map": movement.build(
            track,
            getattr(track, "camera_motion", "unknown"),
            sport=pack.name,
            action_id=pack.action_id,
        ),
        "summary": {
            **stats,
            "rating": measure.rating_label(avg),
            "rating_status": "experimental_unvalidated"
            if avg is not None
            else "not_available",
            "composite": composite,
            "scoring_status": composite["status"],
            **text,
        },
        "events": events,
        "findings": findings,
        "consistency": consistency,
        "criteria_registry": _criteria_registry(pack),
        "session_metrics": session_metrics,
        "stats": professional,
        "event_detection": event_detection,
        "failures": failures_list,
        "quality": quality,
        "needs_review": bool(issues)
        or any(f["review_state"] == "needs_review" for f in findings),
        "degraded": degraded,
        "provenance": provenance_block,
        "recommended_angles": pack.camera_angles,
        "scope_note": pack.scope_note or None,
    }
