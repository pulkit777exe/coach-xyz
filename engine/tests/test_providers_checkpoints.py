"""Provider protocols and stage checkpoint keys."""

from __future__ import annotations

from core import checkpoints, llm, pose, providers, stages, storage


def test_default_provider_classes_satisfy_protocols():
    assert isinstance(llm.Gemini, providers.LLMProvider)
    assert isinstance(pose.Pose, providers.PoseDetector)
    assert isinstance(storage.Local, providers.ObjectStore)
    assert isinstance(storage.S3, providers.ObjectStore)


def test_checkpoint_keys_include_stage_and_version(tmp_path, monkeypatch):
    ckpt = checkpoints.Checkpoints(tmp_path)
    key_a = ckpt.key("track", "sha", 12)
    # Same inputs are deterministic.
    assert key_a == ckpt.key("track", "sha", 12)
    # Different inputs or stages produce different keys.
    assert key_a != ckpt.key("track", "sha", 24)
    assert key_a != ckpt.key("judge", "sha", 12)
    path = ckpt.path("track", key_a, ".npz")
    assert path.parent == tmp_path
    assert path.name == f"track-{key_a}.npz"

    # Bumping a stage version invalidates that stage's keys only.
    original = stages.get
    judge_key = ckpt.key("judge", "sha", 12)

    def bumped(name: str):
        spec = original(name)
        if name == "track" and spec is not None:
            return stages.StageSpec(
                spec.name, spec.version + "-next", spec.start, spec.end, spec.produces
            )
        return spec

    monkeypatch.setattr(stages, "get", bumped)
    assert ckpt.key("track", "sha", 12) != key_a
    assert ckpt.key("judge", "sha", 12) == judge_key


def test_checkpoints_snapshot_records_hit_or_miss(tmp_path):
    ckpt = checkpoints.Checkpoints(tmp_path)
    assert ckpt.snapshot() == {}
    ckpt.record("track", "hit")
    ckpt.record("judge", "miss")
    snap = ckpt.snapshot()
    assert snap == {"track": "hit", "judge": "miss"}
    # Snapshot is a copy: mutating it does not change the store.
    snap["track"] = "miss"
    assert ckpt.snapshot()["track"] == "hit"
