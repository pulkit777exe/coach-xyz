import { getDownloadUrl } from './scan'

/** The same-origin media route authorizes each range request from the session. */
export function useAuthorizedMediaUrl(jobId: string): string {
  return getDownloadUrl(jobId)
}
