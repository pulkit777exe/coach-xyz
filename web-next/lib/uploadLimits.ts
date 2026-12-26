// Client-side upload caps, mirroring the server's defaults (server/src/lib/limits.ts:
// SCAN_UPLOAD_MAX_MB=150, ANON_SCAN_UPLOAD_MAX_MB=20). Client checks are UX only;
// the server is authoritative.

/** Signed-in upload cap. */
export const MAX_FILE_SIZE_BYTES = 150 * 1024 * 1024

/** Anonymous (guest) upload cap. */
export const ANON_MAX_FILE_SIZE_BYTES = 20 * 1024 * 1024
