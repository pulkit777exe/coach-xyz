"""Read-only reconciliation manifest for a SQLite execution-state snapshot.

Run as ``python -m cli.execution_inventory /path/to/engine.db``. Counts and
row fingerprints are emitted without exposing job payloads or identifiers.
"""

import argparse
import hashlib
import json
import sqlite3
from contextlib import closing
from pathlib import Path

# Stable identity order for each persisted record. Scan streams are part of
# the event log independently of jobs.
TABLE_KEYS = {
    "jobs": "id",
    "events": "seq",
    "sessions": "token",
    "upload_intents": "key",
    "retired_uploads": "key",
    "job_artifacts": "id",
}


def _fingerprint(connection: sqlite3.Connection, table: str, key: str) -> dict:
    cursor = connection.execute(f'SELECT * FROM "{table}" ORDER BY "{key}"')
    columns = [column[0] for column in cursor.description]
    digest = hashlib.sha256()
    count = 0
    for row in cursor:
        digest.update(json.dumps(row, ensure_ascii=False, separators=(",", ":")).encode())
        digest.update(b"\n")
        count += 1
    return {"rows": count, "columns": columns, "sha256": digest.hexdigest()}


def inventory(path: Path) -> dict:
    """Inspect one consistent read transaction, including committed WAL data."""
    uri = path.resolve(strict=True).as_uri() + "?mode=ro"
    with closing(sqlite3.connect(uri, uri=True)) as connection:
        connection.execute("BEGIN")
        if connection.execute("PRAGMA quick_check").fetchall() != [("ok",)]:
            raise ValueError("execution database failed SQLite integrity check")
        present = {
            row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        missing = sorted(set(TABLE_KEYS) - present)
        tables = {
            table: _fingerprint(connection, table, key)
            for table, key in TABLE_KEYS.items()
            if table in present
        }
        states = dict(connection.execute("SELECT state, count(*) FROM jobs GROUP BY state"))
        deliveries = dict(connection.execute("SELECT delivered, count(*) FROM events GROUP BY delivered"))
        event_range = connection.execute("SELECT min(seq), max(seq) FROM events").fetchone()
        orphan_artifacts = None
        if "job_artifacts" in present:
            orphan_artifacts = connection.execute(
                "SELECT count(*) FROM job_artifacts a LEFT JOIN jobs j ON j.id=a.job_id WHERE j.id IS NULL"
            ).fetchone()[0]
        return {
            "manifest_version": 1,
            "tables": tables,
            "missing_tables": missing,
            "job_states": states,
            "event_delivery_states": {str(key): count for key, count in deliveries.items()},
            "event_sequence_range": list(event_range),
            "orphan_artifacts": orphan_artifacts,
            "active_jobs": states.get("queued", 0) + states.get("running", 0),
        }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("database", type=Path)
    args = parser.parse_args()
    print(json.dumps(inventory(args.database), sort_keys=True, indent=2))


if __name__ == "__main__":
    main()
