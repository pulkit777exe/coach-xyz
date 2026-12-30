"""Dependency-free Prometheus metrics for the engine process.

The server exposes the durable-queue/outbox series; the engine exposes its own
HTTP and job-execution series under ``coachxyz_engine_*``. Counters, gauges and
histograms are bounded by low-cardinality labels (route template, HTTP status,
job terminal state), so keeping them in process memory is safe on hot paths.

NOTE: ``core.metrics`` is the sport-metrics module (sprint speed, jump height,
balance). This module is process telemetry only; keep the names separate.
"""

from __future__ import annotations

import threading
import time
from collections.abc import Iterable

DEFAULT_HTTP_BUCKETS: tuple[float, ...] = (
    0.005,
    0.01,
    0.025,
    0.05,
    0.1,
    0.25,
    0.5,
    1.0,
    2.5,
    5.0,
    10.0,
)
JOB_BUCKETS: tuple[float, ...] = (1.0, 5.0, 15.0, 30.0, 60.0, 120.0, 300.0, 600.0, 900.0)

_lock = threading.Lock()
_counters: dict[tuple[str, tuple[tuple[str, str], ...]], float] = {}
_gauges: dict[tuple[str, tuple[tuple[str, str], ...]], float] = {}
_histograms: dict[
    tuple[str, tuple[tuple[str, str], ...]],
    tuple[tuple[float, ...], list[int], float, int],
] = {}
_help: dict[str, str] = {}

STARTED = time.monotonic()


def _sanitize(name: str) -> str:
    return "".join(ch if ch.isalnum() or ch in ":_" else "_" for ch in name)


def _labels(labels: dict[str, str] | None) -> tuple[tuple[str, str], ...]:
    return tuple(sorted((str(k), str(v)) for k, v in (labels or {}).items()))


def _register(name: str, help_text: str) -> None:
    _help.setdefault(name, help_text)


def inc_counter(
    name: str,
    labels: dict[str, str] | None = None,
    value: float = 1.0,
    help_text: str | None = None,
) -> None:
    metric = _sanitize(name)
    with _lock:
        _register(metric, help_text or f"{metric} counter")
        key = (metric, _labels(labels))
        _counters[key] = _counters.get(key, 0.0) + value


def set_gauge(
    name: str,
    value: float,
    labels: dict[str, str] | None = None,
    help_text: str | None = None,
) -> None:
    metric = _sanitize(name)
    with _lock:
        _register(metric, help_text or f"{metric} gauge")
        _gauges[(metric, _labels(labels))] = value


def observe_histogram(
    name: str,
    value_seconds: float,
    labels: dict[str, str] | None = None,
    buckets: Iterable[float] = DEFAULT_HTTP_BUCKETS,
    help_text: str | None = None,
) -> None:
    metric = _sanitize(name)
    value = value_seconds if value_seconds >= 0 else 0.0
    with _lock:
        _register(metric, help_text or f"{metric} histogram")
        key = (metric, _labels(labels))
        existing = _histograms.get(key)
        if existing is None:
            bounds = tuple(sorted(float(b) for b in buckets))
            existing = (bounds, [0] * len(bounds), 0.0, 0)
        bounds, counts, total, count = existing
        for idx, bound in enumerate(bounds):
            if value <= bound:
                counts[idx] += 1
        _histograms[key] = (bounds, counts, total + value, count + 1)


def _escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


def _render_labels(labels: tuple[tuple[str, str], ...]) -> str:
    if not labels:
        return ""
    inner = ",".join(f'{k}="{_escape(v)}"' for k, v in labels)
    return "{" + inner + "}"


def _fmt(value: float) -> str:
    if float(value).is_integer():
        return str(int(value))
    return f"{value:.6f}".rstrip("0").rstrip(".")


def render() -> str:
    """Render all currently registered samples in Prometheus text format."""
    lines: list[str] = []
    with _lock:
        counters = dict(_counters)
        gauges = dict(_gauges)
        histograms = dict(_histograms)
        help_map = dict(_help)

    emitted: set[str] = set()
    for (name, labels), value in sorted(counters.items()):
        if name not in emitted:
            lines.append(f"# HELP {name} {help_map.get(name, name)}")
            lines.append(f"# TYPE {name} counter")
            emitted.add(name)
        lines.append(f"{name}{_render_labels(labels)} {_fmt(value)}")

    emitted.clear()
    for (name, labels), value in sorted(gauges.items()):
        if name not in emitted:
            lines.append(f"# HELP {name} {help_map.get(name, name)}")
            lines.append(f"# TYPE {name} gauge")
            emitted.add(name)
        lines.append(f"{name}{_render_labels(labels)} {_fmt(value)}")

    emitted.clear()
    for (name, labels), (bounds, counts, total, count) in sorted(histograms.items()):
        if name not in emitted:
            lines.append(f"# HELP {name} {help_map.get(name, name)}")
            lines.append(f"# TYPE {name} histogram")
            emitted.add(name)
        for bound, bucket_count in zip(bounds, counts, strict=True):
            bl = _render_labels((*labels, ("le", _fmt(bound))))
            lines.append(f"{name}_bucket{bl} {bucket_count}")
        inf_labels = _render_labels((*labels, ("le", "+Inf")))
        lines.append(f"{name}_bucket{inf_labels} {count}")
        lines.append(f"{name}_sum{_render_labels(labels)} {_fmt(total)}")
        lines.append(f"{name}_count{_render_labels(labels)} {count}")

    lines.append("# HELP coachxyz_engine_process_uptime_seconds Engine process uptime in seconds")
    lines.append("# TYPE coachxyz_engine_process_uptime_seconds gauge")
    lines.append(f"coachxyz_engine_process_uptime_seconds {_fmt(time.monotonic() - STARTED)}")
    return "\n".join(lines) + "\n"


def reset_for_tests() -> None:
    with _lock:
        _counters.clear()
        _gauges.clear()
        _histograms.clear()
        _help.clear()


def record_http_request(method: str, route: str, status: int, duration_ms: float) -> None:
    safe_method = method.upper() if method.upper() in {
        "GET",
        "HEAD",
        "POST",
        "PUT",
        "PATCH",
        "DELETE",
        "OPTIONS",
    } else "OTHER"
    labels = {"method": safe_method, "route": route, "status": str(status)}
    inc_counter(
        "coachxyz_engine_http_requests_total",
        labels,
        1.0,
        "Engine HTTP requests served",
    )
    observe_histogram(
        "coachxyz_engine_http_request_duration_seconds",
        duration_ms / 1000.0,
        {"method": safe_method, "route": route},
        DEFAULT_HTTP_BUCKETS,
        "Engine HTTP request duration in seconds",
    )


def record_job_outcome(state: str) -> None:
    inc_counter(
        "coachxyz_engine_job_outcomes_total",
        {"state": state},
        1.0,
        "Engine job terminal outcomes by state",
    )


def record_job_duration(duration_seconds: float) -> None:
    observe_histogram(
        "coachxyz_engine_job_duration_seconds",
        duration_seconds,
        {},
        JOB_BUCKETS,
        "Engine job execution duration in seconds",
    )
