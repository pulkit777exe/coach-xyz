"""MediaPipe pose landmarker, one instance per job.

`detect` returns one (33, 4) array of x, y, z, visibility per person, with x and
y normalized to the image that was passed in. Tests swap `create` for a fake.
"""

import hashlib
import logging
import os
import tempfile
from pathlib import Path

import httpx
import numpy as np

from . import config
from .errors import EngineError

log = logging.getLogger("engine.pose")
PERSON_MODEL_NAME = "efficientdet_lite0.tflite"
PERSON_MODEL_SHA256 = "0720bf247bd76e6594ea28fa9c6f7c5242be774818997dbbeffc4da460c723bb"
MODEL_URL = "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_{v}/float16/latest/pose_landmarker_{v}.task"


def model_path() -> Path:
    s = config.settings
    if s.pose_model_path:
        return Path(s.pose_model_path)
    return s.data_dir / "models" / f"pose_landmarker_{s.pose_model}.task"


def person_model_path() -> Path:
    configured = config.settings.person_model_path
    return (
        Path(configured)
        if configured
        else config.settings.data_dir / "models" / PERSON_MODEL_NAME
    )


def ensure_model() -> Path:
    path = model_path()
    if path.is_file():
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    url = MODEL_URL.format(v=config.settings.pose_model)
    log.info("downloading pose model %s", url)
    try:
        with httpx.stream("GET", url, follow_redirects=True, timeout=120) as r:
            r.raise_for_status()
            fd, tmp = tempfile.mkstemp(dir=path.parent)
            with os.fdopen(fd, "wb") as f:
                for chunk in r.iter_bytes():
                    f.write(chunk)
        os.replace(tmp, path)
    except Exception as exc:
        raise EngineError(
            "POSE_MODEL_MISSING",
            "Pose model is not available on the engine.",
            retryable=True,
            status=503,
        ) from exc
    return path


class Pose:
    def __init__(self) -> None:
        import mediapipe as mp
        from mediapipe.tasks.python import BaseOptions
        from mediapipe.tasks.python.vision import (
            PoseLandmarker,
            PoseLandmarkerOptions,
            RunningMode,
        )

        self._mp = mp
        path = str(ensure_model())

        def make(people: int):
            return PoseLandmarker.create_from_options(
                PoseLandmarkerOptions(
                    base_options=BaseOptions(model_asset_path=path),
                    running_mode=RunningMode.IMAGE,
                    num_poses=people,
                    min_pose_detection_confidence=0.5,
                    min_pose_presence_confidence=0.5,
                )
            )

        self._make = make
        self._landmarkers: dict[int, object] = {}
        self._person_detector = None
        self._person_model_available = person_model_path().is_file()

    def detect(self, bgr: np.ndarray, max_people: int = 1) -> list[np.ndarray]:
        landmarker = self._landmarkers.get(max_people)
        if landmarker is None:
            landmarker = self._landmarkers[max_people] = self._make(max_people)
        rgb = np.ascontiguousarray(bgr[:, :, ::-1])
        result = landmarker.detect(
            self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
        )
        return [
            np.array([[p.x, p.y, p.z, p.visibility] for p in person], dtype=np.float32)
            for person in result.pose_landmarks
        ]

    def person_boxes(self, bgr: np.ndarray) -> list[np.ndarray]:
        """Independent visible-body detections; available on the bundled CPU model."""
        if not self._person_model_available:
            return []
        if self._person_detector is None:
            from mediapipe.tasks.python import BaseOptions
            from mediapipe.tasks.python.vision import (
                ObjectDetector,
                ObjectDetectorOptions,
            )

            path = person_model_path()
            try:
                if hashlib.sha256(path.read_bytes()).hexdigest() != PERSON_MODEL_SHA256:
                    raise ValueError("person model checksum mismatch")
                self._person_detector = ObjectDetector.create_from_options(
                    ObjectDetectorOptions(
                        base_options=BaseOptions(model_asset_path=str(path)),
                        category_allowlist=["person"],
                        score_threshold=0.25,
                        max_results=16,
                    )
                )
            except (OSError, RuntimeError, ValueError):
                log.warning(
                    "Independent person detector unavailable; using pose localization",
                    exc_info=True,
                )
                self._person_model_available = False
                return []

        rgb = np.ascontiguousarray(bgr[:, :, ::-1])
        result = self._person_detector.detect(
            self._mp.Image(image_format=self._mp.ImageFormat.SRGB, data=rgb)
        )
        h, w = bgr.shape[:2]
        boxes = []
        for detection in result.detections:
            b = detection.bounding_box
            box = np.array(
                [
                    max(0, b.origin_x),
                    max(0, b.origin_y),
                    min(w, b.origin_x + b.width),
                    min(h, b.origin_y + b.height),
                ],
                dtype=float,
            )
            if box[2] > box[0] and box[3] > box[1]:
                boxes.append(box)
        return boxes

    def close(self) -> None:
        for landmarker in self._landmarkers.values():
            landmarker.close()
        self._landmarkers.clear()
        if self._person_detector is not None:
            self._person_detector.close()
            self._person_detector = None


def create() -> Pose:
    return Pose()
