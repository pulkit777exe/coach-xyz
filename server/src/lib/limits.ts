// ── Request and upload limits ───────────────────────────────────────────────
// One place for every byte cap the HTTP edge and routes enforce. Env-tunable
// with clamps (see envInt) so a typo can never turn a limit off.
import { envInt } from './env'

const MB = 1024 * 1024

/** Largest upload an attributed (signed-in) caller may send to /api/scan-video. */
export const scanUploadMaxBytes = (): number => envInt('SCAN_UPLOAD_MAX_MB', 150, 1, 500) * MB

/** Anonymous uploads are deliberately much smaller than signed-in ones. */
export const anonScanUploadMaxBytes = (): number =>
  envInt('ANON_SCAN_UPLOAD_MAX_MB', 20, 1, 150) * MB

/** Multipart envelope (boundaries, field headers) on top of the file bytes. */
export const MULTIPART_OVERHEAD_BYTES = 1 * MB

/** Hard cap at the HTTP edge; the scan route applies the per-caller cap. */
export const maxRequestBodyBytes = (): number => scanUploadMaxBytes() + MULTIPART_OVERHEAD_BYTES

/** JSON/metadata bodies (identity, org, chat, …). */
export const maxNonUploadBodyBytes = (): number =>
  envInt('MAX_NON_UPLOAD_BODY_BYTES', 2 * MB, 1024, 64 * MB)
