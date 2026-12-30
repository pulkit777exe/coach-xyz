import BrandMark from '@/components/BrandMark'

/** Inline loading indicator — the animated CoachXYZ mark (inherits text color). */
export function Spinner({ className = '' }: { className?: string }) {
  return (
    <span role="status" aria-label="Loading" className={`inline-block size-4 ${className}`}>
      <BrandMark className="size-4" loading />
    </span>
  )
}

export default Spinner
