"""Pack-level invariants shared by every shipped sport pack.

The paper-backed packs have a dedicated compliance suite; these checks are the
baseline every pack must satisfy before the engine may score with it. They are
deliberately data-oriented: a pack edit that drops a camera gate, breaks a
weight sum, references a phase that does not exist, or points at a metric the
geometry layer cannot compute fails here instead of surfacing as a confident
but meaningless score.
"""

from __future__ import annotations

import re

import numpy as np
import pytest

from core import measure, metrics, sports
from core.track import Track

PACKS = (*sports.KNOWN, "generic")

# Criterion metrics resolved by core.geometry.metric (including the aliases and
# the mean-of-both-sides aggregate names).
CRITERION_METRICS = {
    "elbow_angle",
    "shoulder_angle",
    "knee_angle",
    "hip_angle",
    "ankle_angle",
    "active_knee_angle",
    "trunk_lean_deg",
}

CRITERION_ID = re.compile(r"^[A-Z]{2}\d{2}$")


def track_at() -> Track:
    rate = 12
    t = np.arange(0, 4.0, 1 / rate)
    lm = np.zeros((len(t), 33, 4), np.float32)
    lm[:, :, 3] = 1.0
    lm[:, 12, :2] = [0.50, 0.40]
    lm[:, 14, :2] = [0.55, 0.50]
    lm[:, 16, :2] = [0.60, 0.40]
    lm[:, 11, :2] = [0.45, 0.40]
    lm[:, 23, :2] = [0.46, 0.60]
    lm[:, 24, :2] = [0.54, 0.60]
    lm[:, 26, :2] = [0.46, 0.75]
    lm[:, 28, :2] = [0.46, 0.90]
    lm[:, 25, :2] = [0.54, 0.75]
    lm[:, 27, :2] = [0.54, 0.90]
    return Track(
        t,
        lm,
        np.tile([0, 0, 10, 10.0], (len(t), 1)),
        np.ones(len(t), np.float32),
        1000,
        1000,
        rate,
    )


@pytest.mark.parametrize("name", PACKS)
def test_pack_declares_v3_traceability(name: str):
    pack = sports.load(name)
    assert pack.version == 3
    assert pack.action_id, f"{name}: action id is required for provenance"
    assert pack.pack_version, f"{name}: pack version is required for provenance"
    assert pack.scope_note, f"{name}: scope note keeps product limits visible"
    assert pack.aggregation == "disabled_until_validated"
    assert pack.fallback.get("restricted_states"), (
        f"{name}: fallback must restrict states"
    )
    assert pack.fallback.get("permitted"), (
        f"{name}: fallback must list permitted outputs"
    )

    phase_ids = [p.get("id") for p in pack.phases]
    assert phase_ids and len(phase_ids) == len(set(phase_ids)), (
        f"{name}: phases must be unique"
    )
    assert all(phase_ids), f"{name}: every phase needs an id"

    view_ids = [v.get("id") for v in pack.camera_angles]
    assert view_ids and len(view_ids) == len(set(view_ids)), (
        f"{name}: views must be unique"
    )
    assert all(view_ids), f"{name}: every camera view needs an id"


@pytest.mark.parametrize("name", PACKS)
def test_pack_criteria_are_scorable_and_camera_gated(name: str):
    pack = sports.load(name)
    phase_ids = {p["id"] for p in pack.phases}
    view_ids = {v["id"] for v in pack.camera_angles}

    keys = [c.key for c in pack.criteria]
    ids = [c.criterion_id for c in pack.criteria]
    assert keys and len(keys) == len(set(keys)), (
        f"{name}: criterion keys must be unique"
    )
    assert all(ids) and len(ids) == len(set(ids)), (
        f"{name}: criterion ids must be unique"
    )

    total_weight = 0.0
    for criterion in pack.criteria:
        where = f"{name}:{criterion.key}"
        assert CRITERION_ID.match(criterion.criterion_id or ""), (
            f"{where}: invalid criterion id"
        )
        assert criterion.weight > 0, f"{where}: weight must be positive"
        total_weight += criterion.weight

        assert criterion.metric in CRITERION_METRICS, f"{where}: unsupported metric"
        assert criterion.ideal is not None, (
            f"{where}: ideal range is required for scoring"
        )
        lo, hi = criterion.ideal
        assert lo <= hi, f"{where}: ideal range is inverted"
        assert criterion.acceptable is not None, (
            f"{where}: acceptable range is required"
        )
        alo, ahi = criterion.acceptable
        assert alo <= lo and hi <= ahi, f"{where}: acceptable must contain ideal"

        assert criterion.allowed_views, (
            f"{where}: a criterion without views cannot be gated"
        )
        assert set(criterion.allowed_views) <= view_ids, f"{where}: unknown camera view"
        assert criterion.phase_scope, f"{where}: criterion must declare its phases"
        assert set(criterion.phase_scope) <= phase_ids, f"{where}: unknown phase"
        assert criterion.abstention_states, f"{where}: abstention states are required"
        assert criterion.evidence_type in (
            "measured",
            "conditional",
            "judged",
            "excluded",
        )
        assert criterion.validation_status == "proposed"

    assert total_weight == pytest.approx(1.0), (
        f"{name}: criterion weights must sum to 1"
    )


@pytest.mark.parametrize("name", PACKS)
def test_pack_key_metrics_are_implemented(name: str):
    pack = sports.load(name)
    keys = [m.key for m in pack.key_metrics]
    assert keys and len(keys) == len(set(keys)), (
        f"{name}: key metric keys must be unique"
    )
    for metric in pack.key_metrics:
        assert metric.metric in metrics.DERIVED, (
            f"{name}:{metric.key} points at an unimplemented derived metric"
        )


@pytest.mark.parametrize("name", PACKS)
def test_every_shipped_criterion_is_gated_on_an_unknown_view(name: str):
    pack = sports.load(name)
    rows = measure.measure(track_at(), 10, "right", pack, angle="unknown-view")[
        "criteria"
    ]
    assert len(rows) == len(pack.criteria)
    for row in rows:
        # "unknown-view" is not a declared camera id for any pack, so every
        # criterion must abstain rather than score a projection it cannot see.
        assert row["state"] == "invalid_view", (
            f"{name}:{row['key']} ignored its camera gate"
        )
        assert row["score"] is None and row["source"] is None
        assert row["view_verified"] is False


@pytest.mark.parametrize("name", PACKS)
def test_paper_criteria_reference_real_phases_and_criteria(name: str):
    pack = sports.load(name)
    phase_ids = {p["id"] for p in pack.phases}
    criterion_ids = {c.criterion_id for c in pack.criteria}
    paper_ids = [p.get("criterion_id") for p in pack.paper_criteria]
    assert len(paper_ids) == len(set(paper_ids)), (
        f"{name}: duplicate paper criterion ids"
    )

    for entry in pack.paper_criteria:
        cid = entry.get("criterion_id")
        assert cid, f"{name}: paper criterion without an id"
        assert entry.get("definition"), f"{name}:{cid} needs a definition"
        assert set(entry.get("phase_scope") or ()) <= phase_ids, (
            f"{name}:{cid} references an unknown phase"
        )
        engine_key = entry.get("engine_key")
        if engine_key is not None:
            assert engine_key in {c.key for c in pack.criteria}, (
                f"{name}:{cid} points at a missing engine criterion"
            )

    if not pack.paper_criteria:
        # Product-only packs must not pretend to carry paper traceability.
        for criterion in pack.criteria:
            assert criterion.criterion_id in criterion_ids
            assert "product-only" in pack.scope_note.lower()
