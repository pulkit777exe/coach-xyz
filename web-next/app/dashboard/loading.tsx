import BrandMark from '@/components/BrandMark'

export default function DashboardLoading() {
  return (
    <div
      className="flex min-h-[60vh] items-center justify-center bg-background text-muted-foreground"
      role="status"
      aria-label="Loading"
    >
      <BrandMark className="size-12" loading />
    </div>
  )
}
