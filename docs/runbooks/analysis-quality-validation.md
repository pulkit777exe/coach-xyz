# Analysis quality validation

## 2026-12-26 local run

A short, existing local football broadcast clip was evaluated on CPU with the installed MediaPipe lite model. The clip contains several camera cuts and replays. Copies encoded at four resolutions were processed in temporary storage with Gemini disabled. Original media was left intact. The run measured candidate discovery and coverage of the first selectable candidate, without manually annotated identities.

| Resolution | Candidate subjects | Selected pose confidence | Whole-clip tracking coverage | Scan and track time |
|---|---:|---:|---:|---:|
| 720p | 10 | 0.96 | 28.6% | 6.8s |
| 480p | 8 | 0.96 | 34.7% | 6.36s |
| 360p | 6 | 0.96 | 34.7% | 6.59s |
| 240p | 5 | 0.95 | 24.5% | 2.86s |

The low whole-clip coverage exposed the need to restrict a selected identity to its observed interval, especially across cuts. Subsequent changes added scene-sensitive discovery, interval-based tracking and guidance for limited coverage. The values above precede that interval restriction and are a diagnostic baseline, not identity accuracy estimates.

An additional 360p end-to-end run used the new defender focus, the real pose detector and no Gemini key. It completed in 5 seconds after submission, created a rendered video and recorded two unconfirmed movement candidates. Whole-clip coverage was 21%, the median tracked subject height was 136.6 pixels, and no technique score was produced. The report flagged the limited observation interval and low coverage. The model did not review this footage.

## Release evidence still needed

- Collect authorized, independently annotated clips for each supported sport and role, including continuous and cut footage. Record selected athlete identity and visible intervals.
- Compare detection recall, identity switches, coverage conditional on athlete visibility, event precision/recall and abstention under controlled degradation. Keep original clips and annotations linked to the run manifest.
- Compare baseline tracking with candidate alternatives on the same CPU and memory budget, then repeat the measurements using a separately held-out dataset.
- Score validation requires role-specific annotated criteria. Experimental role profiles currently report descriptive image-plane measurements and coaching practice suggestions, without assigning unsupported numeric technique scores.

The local run demonstrates successful processing and conservative failure handling. General accuracy or reliability across match footage still requires the annotated evaluation above.
