import os
import time

from core import analysis_cache, config


def test_cache_writer_preserves_last_complete_file_on_write_failure():
    path = config.settings.data_dir / "cache" / "review.json"
    path.parent.mkdir(parents=True)
    analysis_cache.write(path, lambda temp: temp.write_text("complete"))

    def interrupted(temp):
        temp.write_text("partial")
        raise OSError("disk full")

    analysis_cache.write(path, interrupted)
    assert path.read_text() == "complete"
    assert list(path.parent.iterdir()) == [path]


def test_cache_prunes_expired_files_and_enforces_the_size_budget(monkeypatch):
    settings = config.settings
    monkeypatch.setattr(settings, "cache_ttl_s", 60)
    monkeypatch.setattr(settings, "cache_max_bytes", 5)
    directory = settings.data_dir / "cache"
    directory.mkdir(parents=True)
    now = time.time()

    def cached(name, modified):
        path = directory / name
        path.write_text("four")
        os.utime(path, (modified, modified))
        return path

    expired = cached("expired.json", now - 70)
    older = cached("older.json", now - 20)
    latest = cached("latest.json", now - 2)

    assert analysis_cache.prune(preview=True) == 2
    assert expired.is_file() and older.is_file() and latest.is_file()
    assert analysis_cache.prune() == 2
    assert latest.is_file()
    assert not older.exists()
    assert not expired.exists()
