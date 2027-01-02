"""Versioned analysis-summary contract at the engine/web seam.

The engine is the canonical producer. `build_summary` transforms a full
engine result (schema v5) into the legacy summary payload stored as
`summary_json` and consumed by the web read model (`web-next/lib/analysisSummary.ts`).

Contract rules:
- `schema_version` identifies the full-result contract the summary was built from.
- Additive fields are fine within a schema version.
- Breaking shape/semantic changes require a schema_version bump and fixture updates.
"""

from __future__ import annotations

import math
from typing import Any

# Tied to engine/core/result.py SCHEMA_VERSION. Bump together.
SUMMARY_SCHEMA_VERSION = 5

# Required top-level keys in the legacy summary payload. Additive keys may exist.
REQUIRED_SUMMARY_KEYS: tuple[str, ...] = (
    "schema_version",
    "sport",
    "form_score",
    "overall_rating",
    "top_tips",
    "summary",
    "strengths",
    "shot_events",
)

# Keys that should be present for a fully-formed v5 summary. Missing keys here
# are contract drift warnings, not hard failures for older/partial payloads.
EXPECTED_SUMMARY_KEYS: tuple[str, ...] = REQUIRED_SUMMARY_KEYS + (
    "action_id",
    "analysis_role",
    "sport_pack_version",
    "player_name",
    "session_date",
    "job_status",
    "rating_status",
    "composite",
    "priority_drill",
    "drill_cards",
    "success_rate_percent",
    "average_form_score",
    "average_score",
    "success_rate",
    "confidence",
    "confidence_kind",
    "pose_confidence",
    "session_metrics",
    "stats",
    "tactical_summary",
    "key_insights",
    "tracking_coverage",
    "total_events",
    "findings",
    "criteria_registry",
    "event_detection",
    "failures",
    "quality",
    "needs_review",
    "provenance",
    "angle",
    "angle_source",
    "detected_angle",
    "scope_note",
    "recommended_angles",
    "video",
    "athlete",
    "movement_map",
)


def _normalize_drill_cards(
    raw: Any, *, priority_drill: str = "", focus_areas: list[str] | None = None
) -> list[dict]:
    cards: list[dict] = []
    if isinstance(raw, list):
        for item in raw:
            if not isinstance(item, dict):
                continue
            title = str(item.get("title") or item.get("name") or "").strip()
            if not title:
                continue
            cards.append(
                {
                    "title": title,
                    "why": str(item.get("why") or item.get("reason") or "").strip()
                    or None,
                    "cue": str(
                        item.get("cue") or item.get("coaching_cue") or ""
                    ).strip()
                    or None,
                    "reps": str(
                        item.get("reps") or item.get("prescription") or ""
                    ).strip()
                    or None,
                    "success_criteria": str(
                        item.get("success_criteria")
                        or item.get("successCriteria")
                        or ""
                    ).strip()
                    or None,
                }
            )
    if cards:
        return cards
    if priority_drill and priority_drill.strip():
        why = None
        if focus_areas:
            for area in focus_areas:
                if isinstance(area, str) and area.strip():
                    why = area.strip()
                    break
        return [
            {
                "title": priority_drill.strip(),
                "why": why,
                "cue": None,
                "reps": None,
                "success_criteria": None,
            }
        ]
    return []


def build_summary(result: dict) -> dict:
    """Build the web-facing summary contract from a full engine result."""
    summary = result["summary"]
    shots = []
    for event in result["events"]:
        measured = [m for m in event["measurements"] if m["score"] is not None]
        matchup = event.get("matchup")
        if matchup:
            matchup = {k: v for k, v in matchup.items() if k != "frames"}
        shots.append(
            {
                "id": event.get("id"),
                "index": event.get("index"),
                "timestamp": event["t"],
                "event_type": event["type"],
                "side": event.get("side"),
                "form_score": event["score"],
                "score_source": event.get("score_source"),
                "feedback": event["feedback"],
                "result": event["result"],
                "event_state": event.get("event_state"),
                "confirmed": event.get("confirmed"),
                "key_observation": event["feedback"],
                "confidence": event["confidence"],
                "confidence_kind": event.get("confidence_kind"),
                "pose_confidence": event.get("pose_confidence"),
                "coverage": event["coverage"],
                "coverage_detail": event.get("coverage_detail"),
                "metrics": event.get("metrics", []),
                "tags": event.get("tags", []),
                "pressure": event.get("pressure"),
                "matchup": matchup,
                "form_breakdown": {
                    m["key"]: "good"
                    if m["score"] >= 0.85
                    else "needs_work"
                    if m["score"] >= 0.5
                    else "poor"
                    for m in measured
                },
                "biomechanics": {
                    "joint_angles": {
                        m["metric"]: m["value"]
                        for m in event["measurements"]
                        if m["value"] is not None
                    },
                    "confidence": event["confidence"],
                    "measured_at_timestamp": event["t"],
                },
                "weighted_scoring": {
                    "composite_score": event["score"],
                    "coverage": event["coverage"],
                    "weighted_rationale": event["feedback"],
                    "criteria": [
                        {
                            "criterion_id": m.get("criterion_id") or m["key"],
                            "criterion": m["key"],
                            "label": m["label"],
                            "metric": m.get("metric"),
                            "measured_value": m["value"],
                            "unit": m["unit"],
                            "ideal_range": m["ideal"],
                            "acceptable_range": m["acceptable"],
                            "score": m["score"],
                            "weight": m["weight"],
                            "source": m["source"],
                            "state": m.get("state"),
                            "evidence_type": m.get("evidence_type"),
                            "validation_status": m.get("validation_status"),
                            "measurement_type": m.get("measurement_type"),
                            "calibration": m.get("calibration"),
                            "confidence": m.get("confidence"),
                            "confidence_kind": m.get("confidence_kind"),
                            "view_verified": m.get("view_verified"),
                            "phase": m.get("phase"),
                            "phase_scope": m.get("phase_scope"),
                            "required_landmarks": m.get("required_landmarks"),
                            "required_objects": m.get("required_objects"),
                            "quality_gate": m.get("quality_gate"),
                            "implementation_note": m.get("implementation_note"),
                            "source_frames": m.get("source_frames") or [],
                            "source_t": m.get("source_t") or [],
                            "skipped": m.get("skipped"),
                            "qualitative_rating": m.get("qualitative_rating"),
                            "rationale": m["note"],
                        }
                        for m in event["measurements"]
                    ],
                },
                "injury_risk": None,
            }
        )
    success_rate = summary.get("success_rate")
    quality = dict(result.get("quality") or {})
    if "needs_review" not in quality:
        quality["needs_review"] = bool(result.get("needs_review"))
    prov = result.get("provenance") or {}
    manifest = prov.get("manifest") or {}
    manifest_pack = manifest.get("sport_pack") or {}
    sport_pack = prov.get("sport_pack")
    if isinstance(sport_pack, dict):
        pack_version = sport_pack.get("version")
    else:
        pack_version = sport_pack
    if pack_version is None:
        pack_version = manifest_pack.get("version", result.get("sport_pack_version"))
    try:
        pack_version = int(pack_version) if pack_version is not None else 0
    except (TypeError, ValueError):
        pack_version = 0
    provenance = {
        "engine": prov.get("engine")
        or (manifest.get("application") or {}).get("engine_version"),
        "model": prov.get("model"),
        "analysis_prompt": str(
            prov.get("prompt") or (manifest.get("prompt") or {}).get("version") or ""
        ),
        "sport": result.get("sport"),
        "sport_pack_version": pack_version,
        "analyzed_at": prov.get("analyzed_at") or manifest.get("evaluated_at"),
    }
    # Additively pass through full provenance/manifest fields needed by evaluation
    # and downstream debugging. Existing normalized keys above take precedence.
    for key in (
        "manifest",
        "sport_pack_manifest",
        "pipeline",
        "prompt_hash",
        "judged_by",
        "judged_at",
        "video_sha256",
        "angle_source",
        "pack_changed_after_judge",
        "pose_model",
        "prompt",
        "sport_pack",
    ):
        if key not in provenance and prov.get(key) is not None:
            provenance[key] = prov.get(key)
    return {
        "schema_version": result.get("schema_version", SUMMARY_SCHEMA_VERSION),
        "sport": result["sport"],
        "action_id": result.get("action_id"),
        "analysis_role": result.get("analysis_role"),
        "sport_pack_version": result.get("sport_pack_version"),
        "player_name": "Player",
        "session_date": None,
        "job_status": result.get("job_status"),
        "form_score": summary.get("average_score"),
        "overall_rating": summary.get("rating"),
        "rating_status": summary.get("rating_status"),
        "composite": summary.get("composite"),
        "top_tips": summary["focus_areas"],
        "summary": summary["text"],
        "strengths": summary["strengths"],
        "priority_drill": summary["priority_drill"],
        "drill_cards": _normalize_drill_cards(
            summary.get("drill_cards"),
            priority_drill=str(summary.get("priority_drill") or ""),
            focus_areas=summary.get("focus_areas")
            if isinstance(summary.get("focus_areas"), list)
            else [],
        ),
        "shot_events": shots,
        "success_rate_percent": success_rate,
        "average_form_score": summary.get("average_score"),
        # Normalised stats for the web UI (0-10 score, 0-1 rates).
        "average_score": summary.get("average_score"),
        "success_rate": round(success_rate / 100, 3)
        if success_rate is not None
        else None,
        "confidence": summary.get("confidence") or 0,
        "confidence_kind": summary.get("confidence_kind"),
        "pose_confidence": summary.get("pose_confidence"),
        "session_metrics": result.get("session_metrics", []),
        "stats": result.get("stats", {}),
        "tactical_summary": summary.get("tactical_summary", ""),
        "key_insights": summary.get("key_insights", []),
        "tracking_coverage": result.get("athlete", {}).get("track_coverage"),
        "video_export_available": result.get("video_export_available", False),
        "total_events": summary["events"],
        "findings": result["findings"],
        "criteria_registry": result.get("criteria_registry", []),
        "event_detection": result.get("event_detection"),
        "failures": result.get("failures", []),
        "quality": quality,
        "needs_review": result["needs_review"],
        "provenance": provenance,
        "angle": result["angle"],
        "angle_source": result.get("angle_source"),
        "detected_angle": result.get("detected_angle"),
        "scope_note": result.get("scope_note"),
        "recommended_angles": result["recommended_angles"],
        "video": result.get("video"),
        "athlete": result.get("athlete"),
        "movement_map": result.get("movement_map"),
    }


def validate_summary(summary: Any) -> list[str]:
    """Return contract issues for a legacy summary payload. Empty means valid."""
    issues: list[str] = []
    if not isinstance(summary, dict):
        return ["summary must be an object"]
    for key in REQUIRED_SUMMARY_KEYS:
        if key not in summary:
            issues.append(f"missing required key: {key}")
    sv = summary.get("schema_version")
    if sv is not None and sv != SUMMARY_SCHEMA_VERSION:
        issues.append(
            f"unsupported schema_version: {sv!r} (expected {SUMMARY_SCHEMA_VERSION})"
        )
    if "shot_events" in summary and not isinstance(summary["shot_events"], list):
        issues.append("shot_events must be a list")
    if "top_tips" in summary and not isinstance(summary["top_tips"], list):
        issues.append("top_tips must be a list")
    if "strengths" in summary and not isinstance(summary["strengths"], list):
        issues.append("strengths must be a list")
    if "summary" in summary and not isinstance(summary["summary"], str):
        issues.append("summary must be a string")
    # Shot event required keys (lightweight check)
    for i, ev in enumerate(summary.get("shot_events") or []):
        if not isinstance(ev, dict):
            issues.append(f"shot_events[{i}] must be an object")
            continue
        for k in ("timestamp", "event_type", "form_score", "feedback"):
            if k not in ev:
                issues.append(f"shot_events[{i}] missing {k}")
    if "drill_cards" in summary:
        cards = summary["drill_cards"]
        if not isinstance(cards, list):
            issues.append("drill_cards must be a list")
        else:
            for i, card in enumerate(cards):
                if not isinstance(card, dict):
                    issues.append(f"drill_cards[{i}] must be an object")
                    continue
                title = card.get("title")
                if not isinstance(title, str) or not title.strip():
                    issues.append(f"drill_cards[{i}].title must be a non-empty string")
                for field in ("why", "cue", "reps", "success_criteria"):
                    if field in card and not (
                        isinstance(card[field], str) or card[field] is None
                    ):
                        issues.append(
                            f"drill_cards[{i}].{field} must be a string or null"
                        )
    if "movement_map" in summary and summary["movement_map"] is not None:
        mm = summary["movement_map"]
        if not isinstance(mm, dict):
            issues.append("movement_map must be an object or null")
        else:
            cols, rows = mm.get("cols"), mm.get("rows")
            if not isinstance(cols, int) or isinstance(cols, bool) or cols <= 0:
                issues.append("movement_map.cols must be a positive integer")
            if not isinstance(rows, int) or isinstance(rows, bool) or rows <= 0:
                issues.append("movement_map.rows must be a positive integer")
            grid = mm.get("grid")
            if not isinstance(grid, list):
                issues.append("movement_map.grid must be a list")
            elif (
                isinstance(cols, int)
                and not isinstance(cols, bool)
                and isinstance(rows, int)
                and not isinstance(rows, bool)
                and len(grid) != rows
            ):
                issues.append("movement_map.grid row count must equal rows")
            elif isinstance(cols, int) and not isinstance(cols, bool):
                for i, row in enumerate(grid):
                    if not isinstance(row, list) or len(row) != cols:
                        issues.append(
                            f"movement_map.grid[{i}] must be a list of length cols"
                        )
                        break
                    if any(
                        not isinstance(v, (int, float))
                        or isinstance(v, bool)
                        or v < 0
                        or not math.isfinite(v)
                        for v in row
                    ):
                        issues.append(
                            f"movement_map.grid[{i}] cells must be non-negative numbers"
                        )
                        break
            if mm.get("camera_motion") not in (None, "static", "panning", "unknown"):
                issues.append(
                    "movement_map.camera_motion must be static, panning, or unknown"
                )
            focus = mm.get("focus")
            if focus is not None:
                if not isinstance(focus, dict):
                    issues.append("movement_map.focus must be an object or null")
                else:
                    label = focus.get("label")
                    if not isinstance(label, str) or not label.strip():
                        issues.append(
                            "movement_map.focus.label must be a non-empty string"
                        )
                    focus_grid = focus.get("grid")
                    if not isinstance(focus_grid, list):
                        issues.append("movement_map.focus.grid must be a list")
                    elif (
                        isinstance(cols, int)
                        and not isinstance(cols, bool)
                        and isinstance(rows, int)
                        and not isinstance(rows, bool)
                        and len(focus_grid) != rows
                    ):
                        issues.append(
                            "movement_map.focus.grid row count must equal rows"
                        )
                    elif isinstance(cols, int) and not isinstance(cols, bool):
                        for i, row in enumerate(focus_grid):
                            if not isinstance(row, list) or len(row) != cols:
                                issues.append(
                                    f"movement_map.focus.grid[{i}] must be a list of length cols"
                                )
                                break
                            if any(
                                not isinstance(v, (int, float))
                                or isinstance(v, bool)
                                or v < 0
                                or not math.isfinite(v)
                                for v in row
                            ):
                                issues.append(
                                    f"movement_map.focus.grid[{i}] cells must be non-negative numbers"
                                )
                                break
    return issues


# Backward-compatible name used by older imports/tests.
legacy_summary = build_summary


# ---------------------------------------------------------------------------
# Internal summary boundary
# ---------------------------------------------------------------------------
# result.build() produces result["summary"] in the *internal* shape (rating,
# events/made/missed counts, focus_areas, text, ...). build_summary() produces
# the *external/web contract* shape (overall_rating, total_events, top_tips,
# shot_events, ...). Engine consumers (render, exports, CLI) should read the
# internal shape; the web reads the contract shape via readAnalysisSummary.


def is_contract_summary(obj: Any) -> bool:
    """True when obj looks like the external/web contract summary."""
    return (
        isinstance(obj, dict)
        and "overall_rating" in obj
        and "shot_events" in obj
        and "total_events" in obj
    )


def internal_summary_from_contract(summary: dict) -> dict:
    """Map a contract summary to the internal summary shape used by engine consumers."""
    sr_pct = summary.get("success_rate_percent")
    if sr_pct is None:
        sr01 = summary.get("success_rate")
        sr_pct = round(float(sr01) * 100, 1) if isinstance(sr01, (int, float)) else None
    composite = summary.get("composite")
    scoring_status = composite.get("status") if isinstance(composite, dict) else None
    return {
        "events": summary.get("total_events", 0),
        "made": summary.get("made", 0),
        "missed": summary.get("missed", 0),
        "average_score": summary.get("average_score", summary.get("form_score")),
        "success_rate": sr_pct,
        "confidence": summary.get("confidence", 0),
        "confidence_kind": summary.get("confidence_kind"),
        "pose_confidence": summary.get("pose_confidence"),
        "rating": summary.get("overall_rating"),
        "rating_status": summary.get("rating_status"),
        "composite": composite,
        "scoring_status": scoring_status,
        "text": summary.get("summary", ""),
        "strengths": summary.get("strengths", []),
        "focus_areas": summary.get("top_tips", []),
        "priority_drill": summary.get("priority_drill", ""),
        "drill_cards": _normalize_drill_cards(
            summary.get("drill_cards"),
            priority_drill=str(summary.get("priority_drill") or ""),
            focus_areas=summary.get("top_tips")
            if isinstance(summary.get("top_tips"), list)
            else [],
        ),
        "tactical_summary": summary.get("tactical_summary", ""),
        "key_insights": summary.get("key_insights", []),
    }


def resolve_internal_summary(result_or_summary: Any) -> dict:
    """Return an internal-shaped summary from a full result or summary dict.

    Accepts the full internal result (result["summary"] is internal), a full
    result whose summary has been replaced with the contract shape, a contract
    summary dict directly, or an internal summary dict directly. Unknown inputs
    return an empty dict.
    """
    if not isinstance(result_or_summary, dict):
        return {}
    # Full result dict: prefer its nested summary.
    nested = result_or_summary.get("summary")
    if isinstance(nested, dict):
        if is_contract_summary(nested):
            return internal_summary_from_contract(nested)
        return nested
    # Direct summary dict.
    if is_contract_summary(result_or_summary):
        return internal_summary_from_contract(result_or_summary)
    # Heuristic: looks like an internal summary.
    if "rating" in result_or_summary or "focus_areas" in result_or_summary:
        return result_or_summary
    if "events" in result_or_summary and "total_events" not in result_or_summary:
        return result_or_summary
    return {}


def _contract_shot_to_internal_event(ev: dict, idx: int) -> dict:
    """Best-effort contract shot_event -> internal event shape."""
    if not isinstance(ev, dict):
        return {}
    ws = (
        ev.get("weighted_scoring")
        if isinstance(ev.get("weighted_scoring"), dict)
        else {}
    )
    criteria = ws.get("criteria") if isinstance(ws.get("criteria"), list) else []
    measurements = []
    for c in criteria:
        if not isinstance(c, dict):
            continue
        row = {
            "criterion_id": c.get("criterion_id"),
            "key": c.get("criterion"),
            "label": c.get("label"),
            "value": c.get("measured_value"),
            "unit": c.get("unit"),
            "ideal": c.get("ideal_range"),
            "acceptable": c.get("acceptable_range"),
            "score": c.get("score"),
            "weight": c.get("weight"),
            "source": c.get("source"),
            "state": c.get("state"),
            "evidence_type": c.get("evidence_type"),
            "validation_status": c.get("validation_status"),
            "measurement_type": c.get("measurement_type"),
            "calibration": c.get("calibration"),
            "source_frames": c.get("source_frames") or [],
            "note": c.get("rationale"),
        }
        # Preserve additively-mapped fields when present (lossless round-trip).
        for src, dst in (
            ("metric", "metric"),
            ("confidence", "confidence"),
            ("confidence_kind", "confidence_kind"),
            ("view_verified", "view_verified"),
            ("phase", "phase"),
            ("phase_scope", "phase_scope"),
            ("required_landmarks", "required_landmarks"),
            ("required_objects", "required_objects"),
            ("quality_gate", "quality_gate"),
            ("implementation_note", "implementation_note"),
            ("source_t", "source_t"),
            ("skipped", "skipped"),
            ("qualitative_rating", "qualitative_rating"),
        ):
            if src in c:
                row[dst] = c[src]
        measurements.append(row)
    out = {
        "id": ev.get("id", f"e{idx}"),
        "index": ev.get("index", idx),
        "type": ev.get("event_type"),
        "t": ev.get("timestamp"),
        "result": ev.get("result"),
        "score": ev.get("form_score"),
        "score_source": ev.get("score_source"),
        "coverage": ev.get("coverage"),
        "confidence": ev.get("confidence"),
        "event_state": ev.get("event_state"),
        "confirmed": ev.get("confirmed"),
        "feedback": ev.get("feedback"),
        "tags": ev.get("tags", []),
        "pressure": ev.get("pressure"),
        "metrics": ev.get("metrics", []),
        "matchup": ev.get("matchup"),
        "measurements": measurements,
    }
    # Preserve event-level fields when present (lossless round-trip).
    for key in ("side", "confidence_kind", "pose_confidence", "coverage_detail"):
        if key in ev:
            out[key] = ev[key]
    return out


def resolve_internal_result(result: Any) -> dict:
    """Normalize a full result to the internal shape consumed by render/exports.

    Internal results pass through unchanged. Contract-shaped summaries/results
    (as produced by build_summary, or full results whose "summary" has been
    replaced by the contract shape) are mapped to an internal-like result so
    engine consumers do not crash on shape drift.
    """
    if not isinstance(result, dict):
        return {}

    summary = result.get("summary")
    # Internal full result: summary is a dict but not contract-shaped.
    if isinstance(summary, dict) and not is_contract_summary(summary):
        # Even for internal results, ensure "events" is a list.
        return result

    # Contract summary passed directly, or full result carrying a contract summary.
    if is_contract_summary(summary) or is_contract_summary(result):
        src = result
        contract_summary = summary if is_contract_summary(summary) else result
        internal_summary = internal_summary_from_contract(contract_summary)
        shot_events = (
            src.get("shot_events") or contract_summary.get("shot_events") or []
        )
        events = [
            _contract_shot_to_internal_event(ev, i + 1)
            for i, ev in enumerate(shot_events)
            if isinstance(ev, dict)
        ]
        # Preserve other top-level fields; overlay normalized summary/events.
        normalized = dict(src)
        normalized["summary"] = internal_summary
        normalized["events"] = events
        # Map contract top-level names to internal names where needed.
        if "needs_review" not in normalized and "quality" in normalized:
            q = normalized.get("quality")
            if isinstance(q, dict):
                normalized["needs_review"] = bool(q.get("needs_review"))
        return normalized

    return result
