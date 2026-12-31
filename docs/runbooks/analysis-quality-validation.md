# Analysis quality validation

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
