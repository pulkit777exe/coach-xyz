from types import SimpleNamespace

from fastapi.testclient import TestClient

from core import pose
from main import app


def test_deep_health_requires_pose_model_and_writable_capacity(tmp_path, monkeypatch):
    from main import shutil

    model = tmp_path / "pose.task"
    model.touch()
    monkeypatch.setattr(pose, "model_path", lambda: model)
    monkeypatch.setattr(shutil, "disk_usage", lambda _path: SimpleNamespace(free=0))
    client = TestClient(app)

    assert client.get("/health").status_code == 200
    degraded = client.get("/health/deep")
    assert degraded.status_code == 503
    assert degraded.json()["workspace_ready"] is False

    monkeypatch.setattr(shutil, "disk_usage", lambda _path: SimpleNamespace(free=2**40))
    healthy = client.get("/health/deep")
    assert healthy.status_code == 200
    assert healthy.json()["pose_model"] is True
    assert healthy.json()["state_backend"] == "sqlite"
    assert healthy.json()["state_ready"] is True

    from core import db

    def unavailable(*_args, **_kwargs):
        raise RuntimeError("fixture database unavailable")

    monkeypatch.setattr(db, "one", unavailable)
    failed = client.get("/health/deep")
    assert failed.status_code == 503
    assert failed.json()["state_ready"] is False
    assert failed.json()["jobs_active"] is None
    assert client.get("/health").status_code == 200
