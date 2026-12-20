import { cn } from '@/lib/utils'

/** The open arc is the observation window; the rising path is the athlete's motion. */
export default function BrandMark({
  className,
  loading = false,
}: {
  className?: string
  loading?: boolean
}) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className={cn('coach-brand-mark', loading ? 'coach-brand-loading' : '', className)}
    >
      <path
        className="coach-brand-arc"
        d="M24.4 7.6a11.8 11.8 0 1 0 0 16.8"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
      />
      <path
        className="coach-brand-trace"
        d="m10.1 20.2 5.2-6.4 4.4 3.5 5.2-7.1"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle className="coach-brand-point" cx="26.5" cy="8.5" r="2.2" fill="currentColor" />
    </svg>
  )
}
