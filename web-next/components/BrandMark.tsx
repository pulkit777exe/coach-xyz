import { cn } from '@/lib/utils'

const rotations = [0, 60, 120, 180, 240, 300]

/** Six curved motion strokes converge on a clear observation point. */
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
      <g className="coach-brand-wheel">
        {rotations.map((angle) => (
          <g key={angle} transform={`rotate(${angle} 16 16)`}>
            <path
              className="coach-brand-petal"
              d="M16 12.7C14.6 8.8 16.4 5.1 20.2 3.8"
              stroke="currentColor"
              strokeWidth="4"
              strokeLinecap="round"
            />
          </g>
        ))}
        <circle cx="16" cy="16" r="1.65" fill="currentColor" />
      </g>
    </svg>
  )
}
