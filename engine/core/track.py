"""Internal tracking used to find the action, not a product-facing tracking overlay.

We follow the action athlete across the clip only so candidate moments and their
measurements are stable. The rendered video and the result focus on short event
windows and on the two players who mattered (see `matchup.py`).
"""

import itertools
import json
from dataclasses import dataclass, field

import cv2
import numpy as np

from . import movement, people
from .errors import EngineError

RECHECK_EVERY = 5
LOST_AFTER = 4
MAX_DRIFT = 0.02
MOTION_EVERY = 6


@dataclass
class Lock:
    signature: np.ndarray | None = None
    box: tuple[float, float, float, float] | None = None
    at: float = 0.0
    first_seen: float | None = None
    last_seen: float | None = None

    @classmethod
    def from_player(cls, player: dict | None) -> "Lock":
        if not player:
            return cls()
        b = player.get("bbox")
        sig = player.get("signature")
        return cls(
            signature=np.array(sig, dtype=np.float32) if sig else None,
            box=(b["x_min"], b["y_min"], b["x_max"], b["y_max"]) if b else None,
            at=float(player.get("frame_timestamp", 0.0)),
            first_seen=player.get("first_seen"),
            last_seen=player.get("last_seen"),
        )


@dataclass
class Track:
    t: np.ndarray  # (n,) seconds
    lm: np.ndarray  # (n, 33, 4), NaN where the athlete was not found
    box: np.ndarray  # (n, 4) pixels
    conf: np.ndarray  # (n,) mean visibility of the core joints, 0 when missing
    width: int
    height: int
    rate: float
    identity_events: list[dict] = field(default_factory=list)
    # "static" | "panning" | "unknown"; estimated from background translation.
    camera_motion: str = "unknown"
    # Hard scene cuts observed during sampling.
    camera_cuts: int = 0
    cut_indices: list[int] = field(default_factory=list)
    body_localized_samples: int = 0
    observed: np.ndarray | None = None

    @property
    def valid(self) -> np.ndarray:
        return ~np.isnan(self.lm[:, 0, 0])

    @property
    def observed_mask(self) -> np.ndarray:
        """Real detector observations; gap interpolation is display-only."""
        return self.observed if self.observed is not None else self.valid

    @property
    def coverage(self) -> float:
        return float(self.observed_mask.mean()) if len(self.t) else 0.0

    @property
    def longest_gap_s(self) -> float:
        if not len(self.t):
            return 0.0
        found = np.flatnonzero(self.valid)
        if len(found) < 2:
            return float(self.t[-1] - self.t[0])
        return float(np.max(np.diff(self.t[found])))

    def save(self, path: str) -> None:
        np.savez_compressed(
            path,
            t=self.t,
            lm=self.lm,
            box=self.box,
            conf=self.conf,
            size=[self.width, self.height],
            rate=self.rate,
            camera_motion=np.array(self.camera_motion),
            camera_cuts=np.array(self.camera_cuts),
            cut_indices=np.array(self.cut_indices, dtype=np.int64),
            body_localized_samples=np.array(self.body_localized_samples),
            observed=self.observed_mask,
            identity_events=np.array(json.dumps(self.identity_events)),
        )

    @classmethod
    def load(cls, path: str) -> "Track":
        d = np.load(path)
        identity_events: list[dict] = []
        if "identity_events" in d:
            try:
                raw = json.loads(str(d["identity_events"]))
                if isinstance(raw, list):
                    identity_events = [ev for ev in raw if isinstance(ev, dict)]
            except Exception:  # noqa: BLE001
                identity_events = []
        return cls(
            d["t"],
            d["lm"],
            d["box"],
            d["conf"],
            int(d["size"][0]),
            int(d["size"][1]),
            float(d["rate"]),
            camera_motion=str(d["camera_motion"])
            if "camera_motion" in d
            else "unknown",
            camera_cuts=int(d["camera_cuts"]) if "camera_cuts" in d else 0,
            cut_indices=d["cut_indices"].tolist() if "cut_indices" in d else [],
            identity_events=identity_events,
            body_localized_samples=int(d["body_localized_samples"])
            if "body_localized_samples" in d
            else 0,
            observed=d.get("observed"),
        )

    def box_at(self, t: float):
        if not len(self.t):
            return None
        right = int(np.searchsorted(self.t, t))
        candidates = [i for i in (right - 1, right) if 0 <= i < len(self.t)]
        i = min(candidates, key=lambda index: abs(self.t[index] - t))
        if not self.observed_mask[i] or abs(self.t[i] - t) > 0.75 / self.rate:
            return None
        # A query on one side of a cut cannot borrow the pose from the other.
        if any(
            min(t, self.t[i]) < self.t[cut] <= max(t, self.t[i])
            for cut in self.cut_indices
        ):
            return None
        return self.box[i]

    def overlay(self) -> dict:
        """Compact landmarks for a client that draws its own skeleton."""
        rows = []
        observed = self.observed_mask
        for i in np.flatnonzero(self.valid):
            rows.append(
                {
                    "t": round(float(self.t[i]), 3),
                    "observed": bool(observed[i]),
                    "lm": np.round(self.lm[i, :, [0, 1, 3]].T, 3).tolist(),
                }
            )
        return {
            "width": self.width,
            "height": self.height,
            "rate": self.rate,
            "frames": rows,
        }


def _fill_gaps(a: np.ndarray, valid: np.ndarray, max_gap: int) -> None:
    idx = np.flatnonzero(valid)
    for lo, hi in itertools.pairwise(idx):
        if 1 < hi - lo <= max_gap + 1:
            k = np.arange(lo + 1, hi)
            f = ((k - lo) / (hi - lo)).reshape(-1, *[1] * (a.ndim - 1))
            a[k] = a[lo] + (a[hi] - a[lo]) * f


def clean(track: Track, max_gap_s: float = 0.8) -> Track:
    """Bridge short gaps and lightly smooth joint positions (3-tap, visibility weighted)."""
    valid = track.valid
    gap = int(max_gap_s * track.rate)
    lm, box = track.lm.copy(), track.box.copy()
    for start, end in itertools.pairwise([0, *track.cut_indices, len(valid)]):
        _fill_gaps(lm[start:end], valid[start:end], gap)
        _fill_gaps(box[start:end], valid[start:end], gap)
    conf = track.conf.copy()
    filled = ~np.isnan(lm[:, 0, 0]) & ~valid
    conf[filled] = 0.5 * np.minimum(np.roll(conf, 1), np.roll(conf, -1))[filled]
    xy = lm[:, :, :2]
    smooth = xy.copy()
    cut_edges = {i for cut in track.cut_indices for i in (cut - 1, cut)}
    for i in range(1, len(xy) - 1):
        if i in cut_edges or np.isnan(xy[i - 1 : i + 2]).any():
            continue
        smooth[i] = 0.25 * xy[i - 1] + 0.5 * xy[i] + 0.25 * xy[i + 1]
    lm[:, :, :2] = smooth
    return Track(
        track.t,
        lm,
        box,
        conf,
        track.width,
        track.height,
        track.rate,
        identity_events=list(track.identity_events),
        camera_motion=track.camera_motion,
        camera_cuts=track.camera_cuts,
        cut_indices=list(track.cut_indices),
        body_localized_samples=track.body_localized_samples,
        observed=track.observed_mask.copy(),
    )


def _roi(box, w: int, h: int, pad: float = 0.6) -> tuple[int, int, int, int]:
    bw, bh = box[2] - box[0], box[3] - box[1]
    return (
        max(0, int(box[0] - bw * pad)),
        max(0, int(box[1] - bh * pad * 0.6)),
        min(w, int(box[2] + bw * pad)),
        min(h, int(box[3] + bh * pad * 0.6)),
    )


def _map_person(lm, x0, y0, cw, ch, w, h):
    lm = lm.copy()
    lm[:, 0] = (x0 + lm[:, 0] * cw) / w
    lm[:, 1] = (y0 + lm[:, 1] * ch) / h
    return people._person(lm, w, h)


def _follow(detector, frame, box, hint=None) -> people.Person | None:
    """Pose in a crop around the predicted box; keep the person closest to it."""
    h, w = frame.shape[:2]
    x1, y1, x2, y2 = _roi(box, w, h)
    if x2 - x1 < 24 or y2 - y1 < 24:
        return None
    found = []
    for lm in detector.detect(frame[y1:y2, x1:x2], 3):
        person = _map_person(lm, x1, y1, x2 - x1, y2 - y1, w, h)
        if person is not None:
            found.append(person)
    if not found:
        return None
    previous = hint if hint is not None else box
    return max(
        found, key=lambda p: max(people.iou(p.box, previous), people.iou(p.box, box))
    )


def _emit_f02(
    events: list[dict] | None,
    *,
    t: float,
    message: str,
    similarity: float | None = None,
    threshold: float | None = None,
    reacquired: bool = False,
    episode: int | None = None,
    attempts: int | None = None,
    reason: str | None = None,
) -> None:
    if events is None:
        return
    payload = {
        "code": "F02_IDENTITY_SWITCH",
        "stage": "track",
        "t": round(float(t), 3),
        "message": message,
        "reacquired": reacquired,
    }
    if similarity is not None:
        payload["similarity"] = round(float(similarity), 3)
    if threshold is not None:
        payload["threshold"] = float(threshold)
    if episode is not None:
        payload["episode"] = int(episode)
    if attempts is not None:
        payload["attempts"] = int(attempts)
    if reason is not None:
        payload["reason"] = reason
    # Dedupe/update by episode when provided to avoid noisy repeated events while
    # keeping the latest informative state; otherwise keep first event only.
    if episode is not None:
        for ev in reversed(events):
            if ev.get("code") == "F02_IDENTITY_SWITCH" and ev.get("episode") == episode:
                ev.update(payload)
                return
    elif any(e.get("code") == "F02_IDENTITY_SWITCH" for e in events):
        return
    events.append(payload)


def identity_failures(events: list[dict] | None) -> list[dict]:
    """Map tracked identity events to result failures (pure, no I/O)."""
    from . import failures

    out: list[dict] = []
    for ev in events or []:
        detail = {k: v for k, v in ev.items() if k not in ("code", "stage", "message")}
        out.append(
            failures.failure(
                ev.get("code", "F02_IDENTITY_SWITCH"),
                ev.get("stage", "track"),
                ev.get("message", "identity reacquisition issue"),
                **detail,
            ).to_dict()
        )
    return out


def _find(
    detector,
    frame,
    t: float,
    lock: Lock,
    last,
    *,
    events: list | None = None,
    reacquire_threshold: float = 0.15,
    episode: int | None = None,
    attempt: int | None = None,
    allow_anchor: bool = True,
) -> people.Person | None:
    found = people.find_people(detector, frame)
    if not found:
        return None
    near_hint = allow_anchor and lock.box is not None and abs(t - lock.at) < 1.5
    hint = last if last is not None else (lock.box if near_hint else None)
    if not allow_anchor and hint is None and lock.signature is None:
        return None

    def score(p: people.Person) -> float:
        look = (
            people.similarity(people.signature(frame, p.box), lock.signature)
            if lock.signature is not None
            else 0.0
        )
        place = people.iou(p.box, hint) if hint is not None else 0.0
        size = (
            (p.box[2] - p.box[0])
            * (p.box[3] - p.box[1])
            / (frame.shape[0] * frame.shape[1])
        )
        if lock.signature is None and hint is None:
            return size * p.conf
        return 0.65 * look + 0.35 * place + 0.05 * p.conf

    ranked = sorted(found, key=score, reverse=True)
    best = ranked[0]
    if (
        lock.box is not None
        and hint is None
        and len(ranked) > 1
        and score(best) - score(ranked[1]) < 0.06
    ):
        # Do not select between equally plausible athletes before an anchor or
        # after tracking was lost. A missing interval is safer than switching.
        return None
    if lock.signature is not None:
        sim = people.similarity(people.signature(frame, best.box), lock.signature)
        if sim < reacquire_threshold and (
            hint is None or people.iou(best.box, hint) < 0.3
        ):
            _emit_f02(
                events,
                t=t,
                similarity=sim,
                threshold=reacquire_threshold,
                reacquired=False,
                episode=episode,
                attempts=attempt,
                reason="low_similarity_reacquire",
                message=(
                    "low-similarity reacquisition while athlete was lost "
                    f"(similarity {sim:.2f} < {reacquire_threshold:.2f} at {t:.2f}s)"
                ),
            )
            return None
    return best


def _dominant(detector, frame, lock: Lock | None = None) -> people.Person | None:
    found = people.find_people(detector, frame)
    if not found:
        return None
    if lock is not None and lock.signature is not None:
        return max(
            found,
            key=lambda p: people.similarity(
                people.signature(frame, p.box), lock.signature
            ),
        )
    return max(
        found,
        key=lambda p: (p.box[2] - p.box[0]) * (p.box[3] - p.box[1]) * max(p.conf, 0.2),
    )


def _sample_frames(cap, indices, stride: int):
    """Decode samples in source order, seeking once per contiguous batch."""
    if not len(indices):
        return
    first = int(indices[0]) * stride
    cap.set(cv2.CAP_PROP_POS_FRAMES, first)
    current = first
    for index in indices:
        target = int(index) * stride
        while current < target:
            if not cap.grab():
                return
            current += 1
        ok, frame = cap.read()
        current += 1
        if not ok:
            return
        yield int(index), frame


def _body_box(detections, pose_box, reference):
    """Associate a genuine body detection with both the pose and prior identity."""
    ranked = []
    pose_area = max(1.0, float(np.prod(pose_box[2:] - pose_box[:2])))
    for box in detections:
        intersection = float(
            np.prod(
                np.maximum(
                    0,
                    np.minimum(box[2:], pose_box[2:])
                    - np.maximum(box[:2], pose_box[:2]),
                )
            )
        )
        continuity = people.iou(box, reference)
        if intersection / pose_area >= 0.55 and continuity >= 0.20:
            ranked.append((0.6 * continuity + 0.4 * people.iou(box, pose_box), box))
    ranked.sort(key=lambda item: item[0], reverse=True)
    if not ranked or (len(ranked) > 1 and ranked[0][0] - ranked[1][0] < 0.06):
        return None
    return ranked[0][1]


def _selected_track(
    cap, detector, lock: Lock, rate: float, progress, cancelled
) -> Track:
    """Follow the selected observation in both directions within its shot.

    The scan interval describes sparse sightings, not identity boundaries.
    Scene cuts and a bounded loss episode are the stopping conditions.
    """
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    stride = max(1, round(fps / rate))
    total = max(1, int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))
    count = (total + stride - 1) // stride
    rate = fps / stride
    times = np.arange(count, dtype=float) / rate
    anchor = int(np.clip(round(lock.at * rate), 0, count - 1))
    anchor_frame = next(_sample_frames(cap, [anchor], stride), None)
    if anchor_frame is None:
        raise EngineError(
            "VIDEO_DECODE_FAILED", "Could not read the selected athlete frame."
        )
    _, frame = anchor_frame
    h, w = frame.shape[:2]
    lms = np.full((count, 33, 4), np.nan, np.float32)
    boxes = np.full((count, 4), np.nan, np.float32)
    confs = np.zeros(count, dtype=np.float32)
    anchor_box = np.asarray(lock.box, dtype=float)
    found = people.find_people(detector, frame, max_people=16)
    cropped = _follow(detector, frame, anchor_box)
    if cropped is not None:
        found.append(cropped)

    def anchor_score(person):
        overlap = people.iou(person.box, anchor_box)
        # Partial keypoints can be inside the independently detected body.
        intersection = np.prod(
            np.maximum(
                0,
                np.minimum(person.box[2:], anchor_box[2:])
                - np.maximum(person.box[:2], anchor_box[:2]),
            )
        )
        contained = intersection / max(1.0, np.prod(person.box[2:] - person.box[:2]))
        if contained >= 0.7 and overlap >= 0.12:
            overlap = max(overlap, 0.25)
        return overlap

    first = max(found, key=anchor_score, default=None)
    if first is None or anchor_score(first) < 0.25:
        raise EngineError(
            "NO_PLAYERS_DETECTED",
            "The selected athlete could not be located at the chosen frame.",
            retryable=True,
        )
    anchor_signature = people.signature(frame, first.box)
    if anchor_signature is None:
        anchor_signature = lock.signature
    detect_bodies = getattr(detector, "person_boxes", None)
    anchor_body = None
    if detect_bodies is not None and first.box[3] - first.box[1] >= h * 0.25:
        anchor_body = _body_box(detect_bodies(frame), first.box, anchor_box)
    # A full body detector is most valuable for large, partially visible athletes.
    use_body = anchor_body is not None
    initial_body = anchor_body if use_body else first.box
    body_localized_samples = int(use_body)
    lms[anchor], boxes[anchor], confs[anchor] = first.lm, initial_body, first.conf
    anchor_scene = people.scene_signature(frame)
    cut_indices: list[int] = []
    identity_events: list[dict] = []
    motion_samples: list[dict] = []
    processed = 1
    # Reverse decoding buffers at most 32 MiB of sampled frames.
    batch_size = max(1, min(16, (32 << 20) // max(1, w * h * 3)))

    def reverse_frames():
        for end in range(anchor, 0, -batch_size):
            indices = range(max(0, end - batch_size), end)
            yield from reversed(list(_sample_frames(cap, indices, stride)))

    def walk(samples, direction: int):
        nonlocal processed, body_localized_samples
        previous = initial_body.copy()
        previous_pose = first.box.copy()
        velocity = np.zeros(2)
        recent_signature = anchor_signature
        previous_scene = anchor_scene
        motion_frame = cv2.cvtColor(anchor_scene[0], cv2.COLOR_BGR2GRAY)
        motion_time = float(times[anchor])
        lost = 0
        # Never silently search the rest of an unrelated clip after losing identity.
        loss_limit = max(4, round(1.5 * rate))
        for i, image in samples:
            processed += 1
            if processed % 10 == 0:
                cancelled()
                progress(min(0.99, processed / count))
            scene = people.scene_signature(image)
            if people.scene_changed(previous_scene, scene):
                cut_indices.append(i if direction > 0 else i + 1)
                break
            previous_scene = scene
            if abs(i - anchor) % MOTION_EVERY == 0:
                gray = cv2.cvtColor(scene[0], cv2.COLOR_BGR2GRAY)
                dt = abs(float(times[i]) - motion_time)
                if dt > 0:
                    (dx, dy), response = cv2.phaseCorrelate(motion_frame, gray)
                    motion_samples.append(
                        {
                            "dt": dt,
                            "dx": dx / gray.shape[1],
                            "dy": dy / gray.shape[1],
                            "response": response,
                        }
                    )
                motion_frame, motion_time = gray, float(times[i])
            predicted = previous + np.tile(velocity, 2)
            local = _follow(detector, image, predicted, hint=previous_pose)
            candidates = [local] if local is not None else []
            if not candidates or lost or i % RECHECK_EVERY == 0:
                candidates.extend(people.find_people(detector, image))
            ranked = []
            for candidate in people._dedupe(candidates):
                overlap = max(
                    people.iou(candidate.box, previous_pose),
                    people.iou(candidate.box, predicted),
                )
                signature = people.signature(image, candidate.box)
                anchor_sim = people.similarity(signature, anchor_signature)
                recent_sim = people.similarity(signature, recent_signature)
                appearance = max(anchor_sim, recent_sim)
                # Appearance alone is insufficient to switch to a distant athlete.
                if overlap < 0.10 or (
                    anchor_signature is not None
                    and appearance < 0.25
                    and overlap < 0.65
                ):
                    continue
                rank = 0.65 * overlap + 0.35 * appearance
                ranked.append((rank, overlap, signature, candidate))
            ranked.sort(key=lambda entry: entry[0], reverse=True)
            if not ranked or (len(ranked) > 1 and ranked[0][0] - ranked[1][0] < 0.06):
                lost += 1
                velocity *= 0.5
                if lost >= loss_limit:
                    _emit_f02(
                        identity_events,
                        t=float(times[i]),
                        similarity=0.0,
                        threshold=0.25,
                        reacquired=False,
                        episode=len(identity_events) + 1,
                        attempts=lost,
                        reason="selected_athlete_lost",
                        message="Selected athlete could no longer be linked reliably.",
                    )
                    break
                continue
            _, overlap, signature, person = ranked[0]
            body = (
                _body_box(detect_bodies(image), person.box, predicted)
                if use_body
                else None
            )
            # If an independent observation is missing, preserve a search prior
            # but export only the actually observed pose box.
            observed_box = body if body is not None else person.box
            body_localized_samples += int(body is not None)
            pose_delta = (
                person.box[:2] + person.box[2:] - previous_pose[:2] - previous_pose[2:]
            ) / 2
            next_box = (
                body
                if body is not None
                else (previous + np.tile(pose_delta, 2) if use_body else person.box)
            )
            delta = (next_box[:2] + next_box[2:] - previous[:2] - previous[2:]) / 2
            velocity = 0.5 * velocity + 0.5 * delta
            previous = next_box.copy()
            previous_pose = person.box.copy()
            if (
                signature is not None
                and anchor_signature is not None
                and people.similarity(signature, anchor_signature) > 0.6
                and overlap > 0.5
            ):
                recent_signature = signature
            lost = 0
            lms[i], boxes[i], confs[i] = person.lm, observed_box, person.conf

    cancelled()
    walk(_sample_frames(cap, range(anchor + 1, count), stride), 1)
    walk(reverse_frames(), -1)
    progress(1.0)
    cuts = sorted(set(cut_indices))
    return Track(
        times,
        lms,
        boxes,
        confs,
        w,
        h,
        rate,
        identity_events=identity_events,
        camera_motion=movement.classify_camera_motion(motion_samples),
        camera_cuts=len(cuts),
        cut_indices=cuts,
        body_localized_samples=body_localized_samples,
    )


def track_athlete(
    path: str,
    detector,
    lock: Lock,
    *,
    rate: float = 12,
    progress=lambda f: None,
    cancelled=lambda: None,
) -> Track:
    cap = cv2.VideoCapture(path)
    if not cap.isOpened():
        raise EngineError("VIDEO_DECODE_FAILED", "Could not read this video.")
    if lock.box is not None:
        try:
            return _selected_track(cap, detector, lock, rate, progress, cancelled)
        finally:
            cap.release()
    fps = cap.get(cv2.CAP_PROP_FPS) or 30.0
    total = max(1, int(cap.get(cv2.CAP_PROP_FRAME_COUNT)))
    stride = max(1, round(fps / rate))
    times, lms, boxes, confs = [], [], [], []
    size = (0, 0)
    box, hint = None, None
    velocity = np.zeros(2)
    lost, primed, n, i = 0, lock.box is not None, 0, -1
    nan_lm = np.full((33, 4), np.nan, np.float32)
    track_events: list[dict] = []
    lost_episode = 0
    lost_search_attempts = 0
    had_low_sim_failure = False
    lost_episode_started_at: float | None = None
    last_t = 0.0
    motion_samples: list[dict[str, float]] = []
    previous_motion: np.ndarray | None = None
    previous_motion_t = 0.0
    previous_scene = None
    cut_indices: list[int] = []
    allow_anchor = True
    try:
        while cap.grab():
            i += 1
            if i % stride:
                continue
            ok, frame = cap.retrieve()
            if not ok:
                continue
            h, w = frame.shape[:2]
            size = (w, h)
            t = i / fps
            last_t = t
            # Candidate discovery gives an observed interval. Do not transfer
            # identity into unrelated footage preceding or following that interval.
            if (
                lock.first_seen is not None and t < max(0.0, lock.first_seen - 0.75)
            ) or (lock.last_seen is not None and t > lock.last_seen + 0.75):
                times.append(t)
                lms.append(nan_lm)
                boxes.append(np.full(4, np.nan))
                confs.append(0.0)
                n += 1
                if n % 10 == 0:
                    cancelled()
                    progress(min(1.0, i / total))
                continue
            # A hard cut invalidates the old shot's box, velocity and motion
            # estimate. Drop positional continuity (keep the appearance lock)
            # and let the next frame reacquire by appearance.
            try:
                current_scene = people.scene_signature(frame)
                if previous_scene is not None and people.scene_changed(
                    previous_scene, current_scene
                ):
                    cut_indices.append(n)
                    box = None
                    hint = None
                    velocity = np.zeros(2)
                    lost = 0
                    lost_episode_started_at = None
                    lost_search_attempts = 0
                    had_low_sim_failure = False
                    allow_anchor = False
                    previous_motion = None
                previous_scene = current_scene
            except Exception:  # noqa: BLE001
                # Scene-cut detection is optional; tracking must never fail for it.
                previous_scene = None
            if n % MOTION_EVERY == 0:
                try:
                    small_w = 160
                    small_h = max(1, round(h * small_w / w))
                    small = cv2.resize(
                        frame, (small_w, small_h), interpolation=cv2.INTER_AREA
                    )
                    gray = cv2.cvtColor(small, cv2.COLOR_BGR2GRAY).astype(np.float32)
                    if (
                        previous_motion is not None
                        and gray.shape == previous_motion.shape
                    ):
                        dt = t - previous_motion_t
                        if dt > 0:
                            window = cv2.createHanningWindow(
                                (small_w, small_h), cv2.CV_32F
                            )
                            (dx, dy), response = cv2.phaseCorrelate(
                                previous_motion, gray, window
                            )
                            motion_samples.append(
                                {
                                    "dt": float(dt),
                                    "dx": float(dx / small_w),
                                    "dy": float(dy / small_w),
                                    "response": float(response),
                                }
                            )
                    previous_motion, previous_motion_t = gray, t
                except Exception:  # noqa: BLE001
                    # A camera estimate is optional; tracking must never fail for it.
                    previous_motion = None
            if not primed:
                first = _dominant(detector, frame, lock)
                if first is not None:
                    box = first.box
                    if lock.signature is None:
                        lock = Lock(
                            signature=people.signature(frame, first.box),
                            box=tuple(first.box),
                            at=t,
                        )
                    primed = True
            found = None
            if box is not None and lost < LOST_AFTER:
                predicted = box + np.tile(velocity, 2)
                found = _follow(detector, frame, predicted, hint=box)
                if (
                    found is not None
                    and lost == 0
                    and people.iou(found.box, box) < MAX_DRIFT
                ):
                    sig = people.signature(frame, found.box)
                    if people.similarity(sig, lock.signature) < 0.25:
                        found = None
                if (
                    found is not None
                    and lock.signature is not None
                    and n % RECHECK_EVERY == 0
                    and people.similarity(
                        people.signature(frame, found.box), lock.signature
                    )
                    < 0.2
                ):
                    found = None
            if found is None:
                emit_episode = None
                emit_attempt = None
                if lost >= LOST_AFTER:
                    if lost_episode == 0 or lost_episode_started_at is None:
                        lost_episode += 1
                        lost_search_attempts = 0
                        had_low_sim_failure = False
                        lost_episode_started_at = t
                    lost_search_attempts += 1
                    emit_episode = lost_episode
                    emit_attempt = lost_search_attempts
                found = _find(
                    detector,
                    frame,
                    t,
                    lock,
                    hint if lost < LOST_AFTER else None,
                    events=track_events if lost >= LOST_AFTER else None,
                    episode=emit_episode,
                    attempt=emit_attempt,
                    allow_anchor=allow_anchor,
                )
                if emit_episode is not None and any(
                    ev.get("code") == "F02_IDENTITY_SWITCH"
                    and ev.get("episode") == emit_episode
                    for ev in track_events
                ):
                    had_low_sim_failure = True
            if found is not None:
                if box is not None:
                    previous = (box[:2] + box[2:]) / 2
                    current = (found.box[:2] + found.box[2:]) / 2
                    velocity = 0.5 * velocity + 0.5 * (current - previous)
                box, hint, lost = found.box, found.box, 0
                lost_episode_started_at = None
                lost_search_attempts = 0
                had_low_sim_failure = False
                if lock.signature is not None and n % RECHECK_EVERY == 0:
                    sig = people.signature(frame, found.box)
                    if sig is not None and people.similarity(sig, lock.signature) > 0.6:
                        lock.signature = 0.9 * lock.signature + 0.1 * sig
                times.append(t)
                lms.append(found.lm)
                boxes.append(found.box)
                confs.append(found.conf)
            else:
                lost += 1
                velocity = velocity * 0.5
                if lost >= LOST_AFTER:
                    box = None
                times.append(t)
                lms.append(nan_lm)
                boxes.append(np.full(4, np.nan))
                confs.append(0.0)
            n += 1
            if n % 10 == 0:
                cancelled()
                progress(min(1.0, i / total))
    finally:
        cap.release()
    if (
        lost >= LOST_AFTER
        and lost_episode_started_at is not None
        and had_low_sim_failure
    ):
        for ev in reversed(track_events):
            if (
                ev.get("code") == "F02_IDENTITY_SWITCH"
                and ev.get("episode") == lost_episode
            ):
                duration = max(0.0, float(last_t) - float(lost_episode_started_at))
                if duration >= 1.0:
                    ev["message"] = (
                        ev.get("message", "identity reacquisition issue")
                        + f"; athlete remained lost without reacquisition for ~{duration:.1f}s"
                    )
                    ev["lost_duration_s"] = round(duration, 2)
                    ev["reacquired"] = False
                break
    if not times or not any(c > 0 for c in confs):
        raise EngineError(
            "NO_PLAYERS_DETECTED",
            "The selected player could not be followed in this video.",
            retryable=True,
        )
    track = Track(
        np.array(times),
        np.stack(lms),
        np.stack(boxes),
        np.array(confs, dtype=np.float32),
        size[0],
        size[1],
        fps / stride,
        identity_events=list(track_events),
        camera_motion=movement.classify_camera_motion(motion_samples),
        camera_cuts=len(cut_indices),
        cut_indices=cut_indices,
    )
    return track
