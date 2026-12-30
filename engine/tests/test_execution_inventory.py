import sqlite3

import pytest

from cli.execution_inventory import inventory
from core import config, db


def test_inventory_tracks_stable_content_and_counts_without_payloads():
    db.run("INSERT INTO jobs(id,state,params,created_at) VALUES ('private-job','queued','{}',1)")
    db.run("INSERT INTO events(stream,type,data,ts) VALUES ('private-job','job.queued','{}',1)")
    path = config.settings.data_dir / "engine.db"
    first = inventory(path)
    assert first == inventory(path)
    assert first["active_jobs"] == 1
    assert first["tables"]["jobs"]["rows"] == 1
    assert first["event_delivery_states"] == {"0": 1}
    assert first["event_sequence_range"] == [1, 1]
    assert first["missing_tables"] == []
    assert "private-job" not in str(first)
    db.run("UPDATE events SET delivered=1")
    second = inventory(path)
    assert second["tables"]["jobs"] == first["tables"]["jobs"]
    assert second["tables"]["events"]["sha256"] != first["tables"]["events"]["sha256"]
    assert second["event_delivery_states"] == {"1": 1}


def test_inventory_does_not_create_missing_database(tmp_path):
    missing = tmp_path / "missing.db"
    with pytest.raises(FileNotFoundError):
        inventory(missing)
    assert not missing.exists()


def test_inventory_can_report_pre_artifact_schema(tmp_path):
    path = tmp_path / "legacy.db"
    with sqlite3.connect(path) as conn:
        conn.execute("CREATE TABLE jobs(id TEXT PRIMARY KEY, state TEXT)")
        conn.execute("CREATE TABLE events(seq INTEGER PRIMARY KEY, delivered INTEGER)")
    report = inventory(path)
    assert "job_artifacts" in report["missing_tables"]
    assert report["orphan_artifacts"] is None
