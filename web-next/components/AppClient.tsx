'use client'

import BrandMark from '@/components/BrandMark'
import LandingPage from '@/components/LandingPage'
import PlayerSelector from '@/components/PlayerSelector'
import AnalysisProgress from '@/components/AnalysisProgress'
import UploadProgress from '@/components/UploadProgress'
import dynamic from 'next/dynamic'

// `ResultsSummary` pulls in GSAP, and GSAP has exactly ONE importer in this app —
// used for a single 0.3s staggered fade-in. Statically importing it here put all
// ~6.4MB of it (plus @gsap/react) into the initial bundle of the LANDING PAGE, for a
// component that renders nothing at all until `jobStatus.summary` exists: a first-time
// visitor, or anyone who has not finished an analysis, paid for it and saw no trace of
// it. This is the same rule the repo already applies to recharts (AGENTS.md: "Heavy
// client visuals load via `next/dynamic`"), and the same fix in `AnalysisDetailClient`.
//
// `ssr: false` because GSAP's plugin registration is client-only — and the component
// already renders a plain loading shell until data arrives, so there is no SSR content
// being deferred.
const ResultsSummary = dynamic(() => import('@/components/ResultsSummary'), {
  ssr: false,
  loading: () => (
    <div className="flex min-h-screen items-center justify-center pt-20">
      <BrandMark className="size-8" loading />
    </div>
  ),
})
import ErrorScreen from '@/components/ErrorScreen'
import ChatLayout from '@/components/ChatLayout'
import { usePipeline } from '@/lib/usePipeline'

export default function AppClient({
  auth0Id,
  orgAuth0Id = null,
}: {
  auth0Id: string | null
  orgAuth0Id?: string | null
}) {
  const {
    pipelineState,
    scanResult,
    angleScans,
    activeAngle,
    jobId,
    jobStatus,
    errorStatus,
    uploadProgress,
    handleFileSelected,
    handlePlayerSelected,
    handlePlayersSelected,
    handleAddAngle,
    handleAngleChange,
    handleRetry,
    handleCancel,
    handleRefreshStatus,
    isCancelling,
    cancelError,
    handleReset,
    handleStartChat,
    handleBackToResults,
  } = usePipeline(auth0Id, null, {})

  const progressPercent = uploadProgress?.percent ?? 0
  const activeScan = angleScans.find((s) => (s.angle ?? 'primary') === activeAngle) ?? scanResult
  const angleLabels = angleScans.map((s) => s.angle ?? 'primary')

  switch (pipelineState) {
    case 'idle':
      return <LandingPage onFileSelected={handleFileSelected} isAuthenticated={Boolean(auth0Id)} />

    case 'uploading':
    case 'scanning':
      return (
        <UploadProgress state={pipelineState} percent={progressPercent} onCancel={handleReset} />
      )

    case 'selecting':
      if (!activeScan)
        return (
          <LandingPage onFileSelected={handleFileSelected} isAuthenticated={Boolean(auth0Id)} />
        )
      return (
        <PlayerSelector
          players={activeScan.players}
          angles={angleLabels}
          activeAngle={activeAngle}
          onAngleChange={handleAngleChange}
          onAddAngle={handleAddAngle}
          onSelect={handlePlayerSelected}
          onSelectMany={auth0Id ? handlePlayersSelected : undefined}
        />
      )

    case 'analyzing':
    case 'rendering':
      return (
        <AnalysisProgress
          status={jobStatus}
          onCancel={jobId ? handleCancel : undefined}
          onRefresh={jobId ? handleRefreshStatus : undefined}
          isCancelling={isCancelling}
          notice={cancelError}
        />
      )

    case 'completed':
      if (!jobStatus || !jobId)
        return (
          <LandingPage onFileSelected={handleFileSelected} isAuthenticated={Boolean(auth0Id)} />
        )
      return (
        <ResultsSummary
          status={jobStatus}
          jobId={jobId}
          onReset={handleReset}
          onStartChat={handleStartChat}
        />
      )

    case 'chatting':
      if (!jobId)
        return (
          <LandingPage onFileSelected={handleFileSelected} isAuthenticated={Boolean(auth0Id)} />
        )
      return (
        <ChatLayout
          auth0Id={auth0Id}
          orgAuth0Id={orgAuth0Id}
          jobId={jobId}
          jobStatus={jobStatus}
          onBackToResults={handleBackToResults}
        />
      )

    case 'error':
      if (!errorStatus)
        return (
          <LandingPage onFileSelected={handleFileSelected} isAuthenticated={Boolean(auth0Id)} />
        )
      return <ErrorScreen error={errorStatus} onRetry={handleRetry} />

    default:
      return <LandingPage onFileSelected={handleFileSelected} isAuthenticated={Boolean(auth0Id)} />
  }
}
