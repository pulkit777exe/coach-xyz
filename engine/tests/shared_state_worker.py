"""Isolated test worker process, using real shared Postgres + object storage."""
import sys
import time
from pathlib import Path

from core import artifacts, config, db, jobs, pipeline, postgres_state, storage


def main():
    job_id = sys.argv[1]
    value = sys.argv[2]
    marker = Path(sys.argv[3]) if len(sys.argv) > 3 else None
    db.initialize()

    def fake_pipeline(job_id, _params):
        config.settings.data_dir.mkdir(parents=True, exist_ok=True)
        path = config.settings.data_dir / "result.json"
        path.write_text('{"worker":"' + value + '"}')
        store = storage.backend()
        if marker is not None:
            put = store.put

            def paused_put(key, source):
                put(key, source)
                marker.write_text(key)
                deadline = time.monotonic() + 30
                while not marker.with_suffix(".release").exists():
                    if time.monotonic() > deadline:
                        raise TimeoutError("test release not received")
                    time.sleep(0.02)

            store.put = paused_put
        artifacts.publish(job_id, store, "result.json", str(path), "result")
        return {}

    pipeline.run = fake_pipeline
    try:
        jobs._run(job_id)
    finally:
        postgres_state.close()


if __name__ == "__main__":
    main()
