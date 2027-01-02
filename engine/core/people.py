"""Finding people in a frame and telling them apart.

`scan` samples the video and picks the frame where the athletes are clearest,
so the coach can choose one. The chosen player is remembered as a box plus a
colour signature of their torso, which the tracker later uses to find them
again.

Detection is deliberately forgiving: a small, distant or partly visible player
is still returned (with a lower confidence) instead of failing the upload. The
choice of athlete is the coach's, and measurement simply skips joints that are
not visible.
"""

import base64
from dataclasses import dataclass

import cv2
import numpy as np

from .errors import EngineError

CORE = [11, 12, 23, 24, 25, 26]
MAX_SIDE = 1280
MIN_PEOPLE = 8
MAX_SCAN_SUBJECTS = 24
STRICT_HEIGHT = 0.06  # a person must fill this much of the frame to count as clear
RELAXED_HEIGHT = 0.03


@dataclass
class Person:
    lm: np.ndarray  # (33, 4), normalized to the full frame
    box: np.ndarray  # x1, y1, x2, y2 in pixels
    conf: float


def iou(a, b) -> float:
    ix = max(0.0, min(a[2], b[2]) - max(a[0], b[0]))
    iy = max(0.0, min(a[3], b[3]) - max(a[1], b[1]))
    inter = ix * iy
    union = (a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - inter
    return inter / union if union > 0 else 0.0


def box_from(lm: np.ndarray, w: int, h: int) -> np.ndarray:
    pts = lm[lm[:, 3] > 0.3]
    if len(pts) < 4:
        pts = lm
    x1, y1 = pts[:, 0].min() * w, pts[:, 1].min() * h
    x2, y2 = pts[:, 0].max() * w, pts[:, 1].max() * h
    px, py = (x2 - x1) * 0.1, (y2 - y1) * 0.1
    return np.array(
        [
            max(0, x1 - px),
            max(0, y1 - py * 1.5),
            min(w - 1, x2 + px),
            min(h - 1, y2 + py),
        ],
        dtype=float,
    )


def _person(lm: np.ndarray, w: int, h: int, relaxed: bool = False) -> Person | None:
    box = box_from(lm, w, h)
    height = box[3] - box[1]
    width = box[2] - box[0]
    min_height = max(
        12 if relaxed else 40, (RELAXED_HEIGHT if relaxed else STRICT_HEIGHT) * h
    )
    if height < min_height or width < (6 if relaxed else 12):
        return None
    return Person(lm=lm, box=box, conf=float(lm[CORE, 3].mean()))


def _detect(detector, crop, x0, y0, w, h, max_people, relaxed=False) -> list[Person]:
    ch, cw = crop.shape[:2]
    k = min(MAX_SIDE / max(ch, cw), max(1.0, min(2.0, 320 / max(1, min(ch, cw)))))
    small = (
        cv2.resize(
            crop,
            None,
            fx=k,
            fy=k,
            interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC,
        )
        if abs(k - 1.0) > 0.01
        else crop
    )
    found = []
    for lm in detector.detect(small, max_people):
        lm = lm.copy()
        lm[:, 0] = (x0 + lm[:, 0] * cw) / w
        lm[:, 1] = (y0 + lm[:, 1] * ch) / h
        person = _person(lm, w, h, relaxed)
        if person:
            found.append(person)
    return found


def _dedupe(people: list[Person]) -> list[Person]:
    kept: list[Person] = []
    for person in sorted(
        people,
        key=lambda p: (p.conf, (p.box[2] - p.box[0]) * (p.box[3] - p.box[1])),
        reverse=True,
    ):
        if all(iou(person.box, other.box) <= 0.5 for other in kept):
            kept.append(person)
    return kept


def _quality(person: Person, w: int, h: int) -> float:
    """How useful a person is for selection: visible and reasonably large."""
    box = person.box
    if w <= 0 or h <= 0:
        return person.conf
    area = (box[2] - box[0]) * (box[3] - box[1]) / (w * h)
    centre = 1.0 - min(1.0, abs((box[0] + box[2]) / 2 / w - 0.5) * 2)
    return person.conf * (0.6 + min(0.9, area * 8)) + 0.1 * centre


def find_people(
    detector, frame: np.ndarray, max_people: int = MIN_PEOPLE
) -> list[Person]:
    """Everyone visible. Small frames are retried relaxed; wide frames in tiles."""
    h, w = frame.shape[:2]
    people = _detect(detector, frame, 0, 0, w, h, max_people)
    if not people:
        people = _detect(detector, frame, 0, 0, w, h, max_people, relaxed=True)
    if len(people) < 2 and w >= 480:
        cut = int(w * 0.55)
        for x0, x1 in ((0, cut), (w - cut, w)):
            people += _detect(detector, frame[:, x0:x1], x0, 0, w, h, max_people)
        if len(people) < 2:
            for x0, x1 in ((0, cut), (w - cut, w)):
                people += _detect(
                    detector, frame[:, x0:x1], x0, 0, w, h, max_people, relaxed=True
                )
    return _dedupe(people)[:max_people]


def scan_people(
    detector, frame: np.ndarray, found: list[Person], max_people: int = 16
) -> list[Person]:
    """Use independent body detections to recover small and cropped scan candidates.

    A candidate still requires actual pose landmarks. Limit additional crops so
    discovery cost remains bounded even in a full stadium.
    """
    found = list(found)
    locate = getattr(detector, "person_boxes", None)
    if locate is None:
        return found
    h, w = frame.shape[:2]
    # Independent overlapping crops recover distant athletes at low resolution,
    # even if the full frame already contains several larger detections.
    if h < 384 and w >= 320:
        cut = int(w * 0.6)
        for x0, x1 in ((0, cut), (w - cut, w)):
            found.extend(
                _detect(
                    detector, frame[:, x0:x1], x0, 0, w, h, max_people, relaxed=True
                )
            )
        found = _dedupe(found)
    bodies = locate(frame)
    additional = 0
    for body in bodies:
        matches = sorted(
            ((iou(p.box, body), i) for i, p in enumerate(found)), reverse=True
        )
        best = matches[0] if matches else (0.0, -1)
        if best[0] >= 0.35 and (len(matches) == 1 or best[0] - matches[1][0] >= 0.10):
            # Keep the landmark-derived geometry for an already resolved athlete.
            # A body box is only used to recover an otherwise missing pose.
            continue
        if additional >= 4 or best[0] >= 0.2:
            continue
        bw, bh = body[2] - body[0], body[3] - body[1]
        x0, y0 = max(0, int(body[0] - 0.25 * bw)), max(0, int(body[1] - 0.2 * bh))
        x1, y1 = min(w, int(body[2] + 0.25 * bw)), min(h, int(body[3] + 0.2 * bh))
        if x1 - x0 < 12 or y1 - y0 < 12:
            continue
        additional += 1
        candidates = _detect(
            detector, frame[y0:y1, x0:x1], x0, y0, w, h, 1, relaxed=True
        )
        if candidates:
            person = candidates[0]
            if iou(person.box, body) >= 0.25:
                found.append(Person(person.lm, body, person.conf))
    return _dedupe(found)[:max_people]


def signature(frame: np.ndarray, box) -> np.ndarray | None:
    """Colour histogram of the torso (hue, saturation, value)."""
    x1, y1, x2, y2 = box
    bw, bh = x2 - x1, y2 - y1
    roi = frame[
        max(0, int(y1 + bh * 0.22)) : int(y1 + bh * 0.58),
        max(0, int(x1 + bw * 0.2)) : int(x2 - bw * 0.2),
    ]
    if roi.size == 0 or min(roi.shape[:2]) < 4:
        return None
    hsv = cv2.cvtColor(roi, cv2.COLOR_BGR2HSV)
    hist = cv2.calcHist(
        [hsv], [0, 1, 2], None, [12, 3, 3], [0, 180, 0, 256, 0, 256]
    ).flatten()
    total = hist.sum()
    return (hist / total).astype(np.float32) if total > 0 else None


def similarity(a, b) -> float:
    if a is None or b is None:
        return 0.0
    return float(np.minimum(a, b).sum())


def _crop_b64(frame: np.ndarray, box) -> str:
    h, w = frame.shape[:2]
    pad_x, pad_y = (box[2] - box[0]) * 0.1, (box[3] - box[1]) * 0.1
    crop = frame[
        max(0, int(box[1] - pad_y)) : min(h, int(box[3] + pad_y)),
        max(0, int(box[0] - pad_x)) : min(w, int(box[2] + pad_x)),
    ]
    k = 256 / max(crop.shape[:2])
    crop = cv2.resize(
        crop,
        None,
        fx=k,
        fy=k,
        interpolation=cv2.INTER_AREA if k < 1 else cv2.INTER_CUBIC,
    )
    ok, buf = cv2.imencode(".jpg", crop, [cv2.IMWRITE_JPEG_QUALITY, 85])
    return base64.b64encode(buf.tobytes()).decode() if ok else ""


def _frame_score(people: list[Person], w: int, h: int) -> float:
    """Best person first, with a small bonus for a frame that offers a choice."""
    ranked = sorted((_quality(p, w, h) for p in people), reverse=True)
    if not ranked:
        return -1.0
    best = ranked[0]
    extras = sum(q for q in ranked[1:] if q > best * 0.65)
    return best + 0.12 * extras


@dataclass
class ScanTrack:
    first: float
    last: float
    last_person: Person
    appearance: np.ndarray | None
    best: dict
    quality: float
    sightings: int = 1
    scene: int = 0


def _observation(frame, person: Person, t: float, sig) -> dict:
    return {
        "confidence": round(person.conf, 2),
        "crop_base64": _crop_b64(frame, person.box),
        "bbox": dict(
            zip(("x_min", "y_min", "x_max", "y_max"), map(int, person.box), strict=True)
        ),
        "frame_timestamp": round(t, 2),
        "signature": sig.tolist() if sig is not None else None,
    }


def _associate(
    tracks: list[ScanTrack],
    detected: list[Person],
    signatures: list,
    t: float,
    gap: float,
    w: int,
    h: int,
    scene: int = 0,
) -> dict[int, int]:
    """Associate sampled detections using appearance and spatial continuity.
    Ambiguous matches remain separate subjects so they can be manually chosen.
    """
    scores = []
    for ti, track in enumerate(tracks):
        if track.scene != scene or t - track.last > gap:
            continue
        for di, person in enumerate(detected):
            appearance = similarity(track.appearance, signatures[di])
            overlap = iou(track.last_person.box, person.box)
            delta = (
                person.box[:2]
                + person.box[2:]
                - track.last_person.box[:2]
                - track.last_person.box[2:]
            ) / 2
            distance = float(np.linalg.norm(delta / [w, h]))
            if distance > 0.35 or (appearance < 0.40 and overlap < 0.35):
                continue
            score = (
                0.65 * appearance
                + 0.25 * overlap
                + 0.10 * max(0.0, 1 - distance / 0.35)
            )
            scores.append((score, ti, di))
    matched, used = {}, set()
    for score, ti, di in sorted(scores, reverse=True):
        if ti in used or di in matched:
            continue
        alternatives = [
            other
            for other, t2, d2 in scores
            if t2 != ti and d2 == di and t2 not in used
        ]
        if alternatives and max(alternatives) >= score - 0.035:
            continue
        matched[di] = ti
        used.add(ti)
    return matched


def scene_signature(frame: np.ndarray) -> tuple[np.ndarray, np.ndarray]:
    thumbnail = cv2.resize(frame, (64, 36), interpolation=cv2.INTER_AREA)
    histogram = cv2.calcHist(
        [thumbnail], [0, 1, 2], None, [8, 8, 8], [0, 256] * 3
    ).flatten()
    histogram /= max(1.0, float(histogram.sum()))
    return thumbnail.astype(np.float32) / 255.0, histogram


def scene_changed(previous, current) -> bool:
    before, old_hist = previous
    after, new_hist = current
    difference = float(np.abs(before - after).mean())
    similarity = float(np.minimum(old_hist, new_hist).sum())
    return (difference > 0.20 and similarity < 0.65) or (
        difference > 0.12 and similarity < 0.55
    )


def scan(
    path: str, detector, progress=lambda done, total: None, samples: int | None = None
) -> list[dict]:
    """Discover candidate athletes across the clip, anchored in observed frames."""
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise EngineError("VIDEO_DECODE_FAILED", "Could not read this video.")
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    duration = cap.get(cv2.CAP_PROP_FRAME_COUNT) / fps
    budget = samples if samples is not None else min(96, max(24, int(duration / 4)))
    count = max(1, min(budget, int(duration * 2) or 1))
    times = np.linspace(0.0, max(0.0, duration - 0.3), count)
    gap = max(2.5, duration / max(count, 1) * 3)
    tracks: list[ScanTrack] = []
    best_frame: list[tuple[int, dict]] = []
    best_score = -1.0
    scene = 0
    previous_scene = None
    try:
        for n, timestamp in enumerate(times):
            index = round(float(timestamp) * fps)
            t = index / fps
            cap.set(cv2.CAP_PROP_POS_FRAMES, index)
            ok, frame = cap.read()
            progress(n + 1, len(times))
            if not ok:
                continue
            current_scene = scene_signature(frame)
            if previous_scene is not None and scene_changed(
                previous_scene, current_scene
            ):
                scene += 1
            previous_scene = current_scene
            primary = find_people(detector, frame, max_people=16)
            detected = scan_people(detector, frame, primary, max_people=16)
            if not detected:
                continue
            h, w = frame.shape[:2]
            signatures = [signature(frame, person.box) for person in detected]
            matches = _associate(tracks, detected, signatures, t, gap, w, h, scene)
            frame_observations = []
            # Keep frame selection based on the independently observed full-frame poses.
            # Recovery candidates extend coverage without displacing a reliable anchor.
            score = _frame_score(primary or detected, w, h)
            is_best_frame = score > best_score
            for di, person in enumerate(detected):
                sig = signatures[di]
                quality = _quality(person, w, h)
                observation = None
                if di in matches:
                    ti = matches[di]
                    track = tracks[ti]
                    track.last = t
                    track.last_person = person
                    track.sightings += 1
                    if quality > track.quality:
                        observation = _observation(frame, person, t, sig)
                        track.best, track.quality = observation, quality
                    if (
                        track.appearance is not None
                        and sig is not None
                        and similarity(track.appearance, sig) > 0.6
                    ):
                        track.appearance = 0.8 * track.appearance + 0.2 * sig
                else:
                    ti = len(tracks)
                    observation = _observation(frame, person, t, sig)
                    tracks.append(
                        ScanTrack(t, t, person, sig, observation, quality, scene=scene)
                    )
                if is_best_frame:
                    frame_observations.append(
                        (ti, observation or _observation(frame, person, t, sig))
                    )
            if is_best_frame:
                best_frame, best_score = frame_observations, score
    finally:
        cap.release()
    if not tracks:
        raise EngineError(
            "NO_PLAYERS_DETECTED",
            "No players detected clearly in this video. Try better lighting or a less crowded frame.",
            retryable=True,
        )
    # Retain the familiar left-to-right anchor frame, then include athletes
    # who were visible only earlier or later in the clip.
    ordered = sorted(best_frame, key=lambda item: item[1]["bbox"]["x_min"])
    primary = {ti for ti, _ in ordered}
    others = sorted(
        (i for i in range(len(tracks)) if i not in primary),
        key=lambda i: (tracks[i].sightings, tracks[i].quality),
        reverse=True,
    )
    ordered.extend((ti, tracks[ti].best) for ti in others)
    return [
        {
            **observation,
            "player_index": index,
            "first_seen": round(tracks[ti].first, 2),
            "last_seen": round(tracks[ti].last, 2),
        }
        for index, (ti, observation) in enumerate(ordered[:MAX_SCAN_SUBJECTS], start=1)
    ]
