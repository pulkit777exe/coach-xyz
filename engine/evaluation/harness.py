"""Offline evaluation harness CLI.

Loads one engine result JSON and an annotation JSON file, runs the protocol
ablation (B0..B4) and writes/serializes the report. This stays independent from
``pipeline.run()``; it only consumes exported result files.

Annotation file shape::

    {
      "version": 1,
      "windows": [
        {
          "clip_id": "clip-1",
          "start_s": 0.5,
          "end_s": 3.0,
          "event_confirmed": true,
          "ratings": {"BB04": "consistent", "BB05": "functional"},
          "athlete_id": "athlete-1",
          "session_id": "session-1",
          "phase_boundaries": {"preparation": [0.0, 1.0]}
        }
      ]
    }

Usage::

    python -m evaluation.harness --result result.json \
        --annotations annotations.json [--training training.json] \
        [--clip-id clip-1] [--out report.json]
"""

from __future__ import annotations

import argparse
import json
from pathlib import Path
from typing import Any

from . import protocol


def _parse_window(raw: Any, index: int) -> protocol.AnnotatedWindow:
    if not isinstance(raw, dict):
        raise TypeError(f"window {index} must be an object")
    clip_id = raw.get("clip_id")
    if not isinstance(clip_id, str) or not clip_id.strip():
        raise ValueError(f"window {index} missing clip_id")
    try:
        start_s = float(raw["start_s"])
        end_s = float(raw["end_s"])
    except (KeyError, TypeError, ValueError) as exc:
        raise ValueError(f"window {index} has invalid start_s/end_s") from exc
    if end_s <= start_s:
        raise ValueError(f"window {index} end_s must be greater than start_s")
    ratings_raw = raw.get("ratings") or {}
    if not isinstance(ratings_raw, dict):
        raise TypeError(f"window {index} ratings must be an object")
    allowed = set(protocol.ORDINAL_RATINGS) | set(protocol.NON_SCORED_RATINGS)
    ratings: dict[str, str] = {}
    for criterion, rating in ratings_raw.items():
        if not isinstance(criterion, str) or not criterion:
            raise ValueError(f"window {index} has an empty criterion id")
        if rating not in allowed:
            raise ValueError(
                f"window {index} criterion {criterion} has invalid rating {rating!r}"
            )
        ratings[criterion] = rating
    phases_raw = raw.get("phase_boundaries")
    phases: dict[str, tuple[float, float]] | None = None
    if phases_raw is not None:
        if not isinstance(phases_raw, dict):
            raise ValueError(f"window {index} phase_boundaries must be an object")
        phases = {}
        for phase_id, span in phases_raw.items():
            if (
                not isinstance(phase_id, str)
                or not isinstance(span, (list, tuple))
                or len(span) != 2
            ):
                raise ValueError(f"window {index} has malformed phase boundary")
            phases[phase_id] = (float(span[0]), float(span[1]))
    return protocol.AnnotatedWindow(
        clip_id=clip_id,
        start_s=start_s,
        end_s=end_s,
        event_confirmed=bool(raw.get("event_confirmed", False)),
        ratings=ratings,
        athlete_id=raw.get("athlete_id"),
        session_id=raw.get("session_id"),
        phase_boundaries=phases,
    )


def load_annotations(data: Any) -> list[protocol.AnnotatedWindow]:
    """Validate an annotation payload (parsed JSON) into protocol windows."""
    if isinstance(data, list):
        windows = data
    elif isinstance(data, dict):
        if data.get("version", 1) != 1:
            raise ValueError(f"unsupported annotations version: {data.get('version')}")
        windows = data.get("windows")
    else:
        raise TypeError("annotations must be an object or list")
    if not isinstance(windows, list) or not windows:
        raise ValueError("annotations must contain at least one window")
    return [_parse_window(item, i) for i, item in enumerate(windows)]


def load_annotations_file(path: str | Path) -> list[protocol.AnnotatedWindow]:
    return load_annotations(json.loads(Path(path).read_text(encoding="utf-8")))


def evaluate_files(
    result_path: str | Path,
    annotations_path: str | Path,
    *,
    training_path: str | Path | None = None,
    clip_id: str | None = None,
    modes: tuple[str, ...] = protocol.MODES,
    iou_threshold: float = 0.5,
) -> dict:
    result = json.loads(Path(result_path).read_text(encoding="utf-8"))
    windows = load_annotations_file(annotations_path)
    if clip_id is not None:
        windows = [window for window in windows if window.clip_id == clip_id]
        if not windows:
            raise ValueError(f"no annotated windows for clip_id {clip_id!r}")
    training = load_annotations_file(training_path) if training_path else None
    return protocol.evaluate(
        result,
        windows,
        modes=modes,
        training=training,
        iou_threshold=iou_threshold,
    )


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Run the offline evaluation protocol")
    parser.add_argument("--result", required=True, help="Engine result JSON file")
    parser.add_argument("--annotations", required=True, help="Annotation JSON file")
    parser.add_argument("--training", help="Training annotations for the B0 baseline")
    parser.add_argument("--clip-id", help="Evaluate only windows for this clip id")
    parser.add_argument("--iou", type=float, default=0.5, help="IoU threshold")
    parser.add_argument(
        "--modes",
        default=",".join(protocol.MODES),
        help="Comma-separated evaluation modes",
    )
    parser.add_argument("--out", help="Write the report JSON here instead of stdout")
    parser.add_argument(
        "--research-export",
        action="store_true",
        help="Print the research_view of the result instead of the report",
    )
    args = parser.parse_args(argv)

    modes = tuple(mode.strip() for mode in args.modes.split(",") if mode.strip())
    if args.research_export:
        result = json.loads(Path(args.result).read_text(encoding="utf-8"))
        payload = protocol.research_view(result)
        text = json.dumps(payload, indent=2, sort_keys=True)
    else:
        report = evaluate_files(
            args.result,
            args.annotations,
            training_path=args.training,
            clip_id=args.clip_id,
            modes=modes,
            iou_threshold=args.iou,
        )
        text = json.dumps(report, indent=2, sort_keys=True)
    if args.out:
        Path(args.out).write_text(text + "\n", encoding="utf-8")
    else:
        print(text)
    return 0


if __name__ == "__main__":  # pragma: no cover - CLI entry point
    raise SystemExit(main())
