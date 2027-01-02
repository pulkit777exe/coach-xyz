# Analysis quality validation

## 2027-01-01 architecture and playback qualification

The previous annotated pilot was repeated on the same footage and labels. A second renderer-only inspection decoded the actual football, cricket and tennis MP4s at known timestamps. The old tennis artifact contained only three seconds of a static card from an eight-second clip. The other videos appended a 2.5-second card to the source timeline, and the event panels obscured the action. Synthetic media confirmed that a three-second video track could be muxed with eight seconds of audio, and that a 321×241 source failed the even-dimension writer.

### Implemented changes

- Selected-athlete tracking now begins at the selected frame, follows both directions within the shot and stops at a hard cut or sustained identity loss. The sparse discovery interval is evidence for selection rather than a hard duration limit. Reverse decoding is bounded to approximately 32 MiB of sampled frames. Interpolated samples are marked separately and excluded from technique measurements, pose coverage and motion evidence.
- The bundled CPU EfficientDet-Lite0 int8 person detector independently localizes large athletes when a compatible full-body observation is available. This prevents a partially visible pose from shrinking the search region, while preserving the pose model's own landmark observations. It uses the existing MediaPipe dependency and a pinned, checksummed 4.6 MB model. A pose-only search remains available when the local model is absent.
- Video playback keeps the source timeline for both event and no-event clips. The smaller review captions and canonical primary pose preserve the visible action, with no skeleton carried over a cut or missing observation. The web player has a separate, keyboard-accessible event timeline, retains native media controls and uses no animation loop or duplicate on-video callouts.
- Unconfirmed candidates retain descriptive pose evidence but do not trigger additional opponent inference or display a technique assessment badge. Confirmed-event matchups require a contemporaneous link to the selected athlete. Wrist, ankle and hip proxies now carry image-plane labels.
- The model review reel is limited to candidate context within the same shot, seeks directly to those intervals, and skips construction when provider quota or credential circuits are open. Detection and pose model hashes and stage versions fence previously cached work.

The selected-anchor and independent-localization design uses the motion/appearance association principles in [BoT-SORT](https://arxiv.org/abs/2206.14651) and the separation of localization from identity in [ByteTrack](https://arxiv.org/abs/2110.06864). The current implementation uses the existing CPU MediaPipe stack. The [Google Object Detector documentation](https://developers.google.com/edge/mediapipe/solutions/vision/object_detector) describes EfficientDet-Lite0 and its resource trade-offs.

### Measured improvement

| Clip          | Previous IoU ≥ 0.50 | Current observed IoU ≥ 0.50 | Current observed coverage | Absent-target false tracks |
| ------------- | ------------------: | --------------------------: | ------------------------: | -------------------------: |
| Football 720p |                 6/7 |                         6/7 |                     15.5% |                        0/5 |
| Cricket 720p  |                 0/8 |                         5/8 |                     56.0% |                          — |
| Tennis 720p   |                2/14 |                       14/14 |                     99.0% |                          — |
| Football 360p |                 4/7 |                         6/7 |                     20.6% |                        0/5 |
| Football 240p |                 5/7 |                         6/7 |                     20.6% |                        0/5 |

Original-resolution localization improved from 8/29 to 25/29 sampled visible frames. The cricket body detector localized 49 sampled poses, and the player remained localized through much of the first shot. The 240p discovery still required a manual anchor. Reduced whole-clip football coverage reflects restricting identity to the selected camera shot. All five jobs completed, independently observed matches equaled the interpolated display matches at the labeled timestamps, and no target track appeared in the repeated absent-target samples.

The benchmark uses a selected anchor matched to manual labels, approximate boxes, three unique clips, and no independent coach labels. All analyses used the pose fallback, and zero events were confirmed. These results validate the direction of the tracking correction without establishing population-wide accuracy or expert technique agreement.

### Output and resource checks

| Clip          | Previous rendered duration | Current rendered duration | Source duration |
| ------------- | -------------------------: | ------------------------: | --------------: |
| Football 720p |                    10.510s |                    8.025s |          8.033s |
| Cricket 720p  |                    10.480s |                    8.000s |          8.000s |
| Tennis 720p   |                     3.000s |                    8.000s |          8.000s |
| Football 240p |                    10.510s |                    8.025s |          8.025s |

All five outputs used H.264/yuv420p and decoded successfully. The synthetic audio and odd-dimension regression cases passed. Local CPU analysis including rendering took approximately 3–12 seconds per eight-second clip in the final hybrid run; this is a small local diagnostic and not a hosted latency guarantee. EfficientDet-Lite0 independent detection took a median 22–25 ms per frame on the original-resolution samples. The final pose fallback bypassed all per-event opponent inference and did not call Gemini. Rendering memory no longer grows with a preallocated landmark array per video frame or sprite per event.

### Next engineering work and release qualification

| Priority | Change                                                                                                                                                                                                                                                                                                                       | Verification                                                                                                                                                                                                                                                                                                                                         |
| -------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P0       | Benchmark independent person discovery and a stronger pose model on distant, cropped, occluded and fast-moving athletes. Keep person location separate from keypoint validity. Evaluate a confidence-aware multi-person tracker with camera compensation on the same CPU budget before replacing the current implementation. | Collect held-out labels for all supported sports and roles. Measure discovery recall, identity switches/IDF1, conditional localization recall at IoU 0.50, pose error on visible joints and abstention. Proposed target is at least 90% visible-frame localization on each held-out use case, with no attribution to an absent athlete across a cut. |
| P0       | Validate real model review using a valid Gemini credential. Add sport-specific event intervals and independently labeled action examples before making phase, equipment or technique claims.                                                                                                                                 | Evaluate temporal event precision/recall/F1, ordinal criterion agreement, failure abstention and cost per confirmed action. Calibrate thresholds on a training set and report held-out results.                                                                                                                                                      |
| P1       | Normalize variable-frame-rate and rotated inputs to an explicit source presentation-timestamp mapping shared by scan, pose, model proxy, crops, thumbnails, playback and clips. Retain original media for review.                                                                                                            | Test portrait, rotated MOV, VFR phone footage, high frame rates, long inputs, audio synchronization and seeking within one frame of the annotation. Use FFmpeg's documented timestamp and frame-rate conversion behavior.                                                                                                                            |
| P1       | Make result readiness and optional annotated export independently recoverable within the existing PostgreSQL-backed execution model. Add an authorized overlay toggle and a source-first player; render burn-in exports on demand when supported.                                                                            | Verify result availability, export idempotency, lease fencing, cancellation and restart recovery in both local-disk and S3 modes. Measure peak RSS and CPU-seconds per video minute across concurrent jobs.                                                                                                                                          |
| P1       | In S3 mode evaluate a short-lived, job-scoped playback grant after verified authorization so media can bypass the Next/API byte-proxy chain. Preserve the existing range stream for local storage and capability compatibility.                                                                                              | Six-persona plus guest browser tests for seeking, download, expiry, revocation and cross-tenant denial. Compare API CPU/egress and time to first frame before enabling.                                                                                                                                                                              |
| P2       | Evaluate equipment and ball detectors only where validated sport criteria require them. Preserve explicit image-plane units until calibrated multi-view or physical geometry exists.                                                                                                                                         | Report object detection reliability, physical-unit calibration error and expert agreement. Do not label wrist motion as bat, ball or racket speed.                                                                                                                                                                                                   |

Source timestamp normalization should use the [FFmpeg filter documentation](https://ffmpeg.org/ffmpeg-filters.html). These priorities preserve the three deployable tiers, durable PostgreSQL state and optional local/S3 media architecture. A valid Gemini credential and held-out annotation set are still required to release a complete sport-technique accuracy claim.

## 2026-12-31 annotated pilot

Three existing local clips were manually labeled from timestamped contact sheets before running inference: football (a sliding challenge followed by a cut to another match), cricket (a partially cropped net batsman with a visible swing), and tennis (a near-baseline athlete during preparation, with no completed stroke). The 34 distinct labeled frames contained 29 visible-target and five absent-target samples. Two lower-resolution football copies reused the same labels. There are two positive event windows and two negative windows across the unique clips. No expert technique ratings were available.

The actual MediaPipe lite discovery and analysis pipeline ran on CPU with local isolated storage. A candidate was counted as discoverable when its anchor overlapped a labeled target by at least 0.30 IoU within 0.32 seconds. The evaluator selected the best qualifying candidate using the annotations, simulating correct manual selection. The 240p run used a manually supplied anchor after discovery failed, so it measures tracking conditional on that intervention. Tracking was evaluated at the nearest sampled timestamp (within 0.12 seconds); overlapping boxes at IoU ≥ 0.50 were counted as matches.

| Clip          | Discoverable  | Visible matches (IoU ≥ 0.50) | Median IoU when present | Whole-clip coverage | False tracks on absent samples |
| ------------- | ------------- | ---------------------------: | ----------------------: | ------------------: | -----------------------------: |
| Football 720p | Yes           |                          6/7 |                   0.681 |               27.8% |                            0/5 |
| Cricket 720p  | Yes           |                          0/8 |                   0.191 |               70.0% |                              — |
| Tennis 720p   | Yes           |                         2/14 |                   0.755 |               13.0% |                              — |
| Football 360p | Yes           |                          4/7 |                   0.786 |               18.6% |                            0/5 |
| Football 240p | Manual anchor |                          5/7 |                   0.683 |               23.7% |                            0/5 |

All five analysis jobs completed. At original resolution, eight of 29 visible samples matched at IoU ≥ 0.50. The cricket result demonstrates that high tracking coverage alone is insufficient evidence of correct athlete localization. The tennis discovery selected a single-sighting interval at 4.11s, and the interval restriction left most annotated frames untracked. The football variants did not return a track on any of the 15 repeated absent-target samples; the 360p variant did not report the camera cut itself. These small, correlated samples are diagnostic observations.

Gemini authentication failed with HTTP 401 before any video was sent. The runs therefore used the pose fallback. All five flagged the result for review and withheld technique scores. They produced seven unconfirmed movement candidates and zero confirmed events. Confirmed-event recall and F1 were zero for the positive football and cricket windows; tennis produced no false confirmed event. There is no defined precision when there are zero confirmed predictions. Technique agreement is unmeasured because ordinal reference labels were unavailable.

Two issues identified during qualification were fixed and the five clips were processed again:

- The evaluation harness accepts the explicit no-model manifest with a prompt implementation hash, without inventing an executed prompt hash, and returns F1 of zero for missed positive event annotations.
- Descriptive pose measurements without validated scored target ranges no longer generate a positive mechanics assessment.

The second run reproduced the localization counts above. Discovery and analysis together took approximately 6.1–23.0 seconds per clip on the local CPU. The source footage and annotations remain local. The separate user report records source SHA-256, individual sample timestamps, bounding-box overlap, candidate discovery and evaluation provenance.

## 2026-12-26 local run

A short, existing local football broadcast clip was evaluated on CPU with the installed MediaPipe lite model. The clip contains several camera cuts and replays. Copies encoded at four resolutions were processed in temporary storage with Gemini disabled. Original media was left intact. The run measured candidate discovery and coverage of the first selectable candidate, without manually annotated identities.

| Resolution | Candidate subjects | Selected pose confidence | Whole-clip tracking coverage | Scan and track time |
| ---------- | -----------------: | -----------------------: | ---------------------------: | ------------------: |
| 720p       |                 10 |                     0.96 |                        28.6% |                6.8s |
| 480p       |                  8 |                     0.96 |                        34.7% |               6.36s |
| 360p       |                  6 |                     0.96 |                        34.7% |               6.59s |
| 240p       |                  5 |                     0.95 |                        24.5% |               2.86s |

The low whole-clip coverage exposed the need to restrict a selected identity to its observed interval, especially across cuts. Subsequent changes added scene-sensitive discovery, interval-based tracking and guidance for limited coverage. The values above precede that interval restriction and are a diagnostic baseline, not identity accuracy estimates.

An additional 360p end-to-end run used the new defender focus, the real pose detector and no Gemini key. It completed in 5 seconds after submission, created a rendered video and recorded two unconfirmed movement candidates. Whole-clip coverage was 21%, the median tracked subject height was 136.6 pixels, and no technique score was produced. The report flagged the limited observation interval and low coverage. The model did not review this footage.

## Release evidence still needed

- Collect authorized, independently annotated clips for each supported sport and role, including continuous and cut footage. Record selected athlete identity and visible intervals.
- Compare detection recall, identity switches, coverage conditional on athlete visibility, event precision/recall and abstention under controlled degradation. Keep original clips and annotations linked to the run manifest.
- Compare baseline tracking with candidate alternatives on the same CPU and memory budget, then repeat the measurements using a separately held-out dataset.
- Score validation requires role-specific annotated criteria. Experimental role profiles currently report descriptive image-plane measurements and coaching practice suggestions, without assigning unsupported numeric technique scores.

The pilot establishes processing and conservative failure handling, but its localization and event results are insufficient for an accuracy release gate. Prioritize athlete localization during cropping and movement, discovery fragmentation across continuous footage, and a valid Gemini credential before the independent held-out assessment.

## Private Blob and presentation-clock candidate (2027-01-01)

The engine now normalizes irregular presentation timestamps, rotation and unsupported browser codecs into a cached, uniform source clock. Scan, pose tracking, review reels and rendering use the same clock. Original bytes are retained. When source normalization is needed, the browser can use the normalized source artifact. Annotated video export can run independently from analysis completion with the saved pose checkpoint and a deterministic child job ID.

An expanded CPU-only diagnostic used the earlier football, cricket and tennis clips, plus 12 manually marked visible frames from an authorized basketball training clip. In the object-assisted discovery run, football 720p matched 5/7 visible frames at IoU ≥ 0.50, cricket 5/8, tennis 14/14 and basketball 12/12 using a manual anchor. Football 360p matched 6/7 and 240p matched 7/7. The low-resolution candidates were discoverable in that run. Football's original-resolution score regressed by one frame from the previous pilot, and basketball discovery fell just below the 0.30 anchor criterion. These results are diagnostic, correlated samples and do not validate sport-wide technique accuracy. The provider rejected both configured Gemini credentials with HTTP 401, and the fallback produced zero confirmed events on the actual clips. Synthetic baseball and hockey cases cover pipeline completion and abstention when the model is unavailable.

Future release qualification requires a fresh held-out annotated set, valid Gemini credentials, genuine baseball and hockey samples and independent coach review. Preserve the identity and physical-unit evidence gates when improving event recall. The storage move to Vercel Private Blob and optional rendering separate network transfer and CPU-bound computation; they do not change technique validation requirements.
