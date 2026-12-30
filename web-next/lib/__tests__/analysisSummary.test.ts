import { describe, expect, it } from 'vitest'
// Canonical fixture shared across engine, server and web (see contracts/README.md).
import fixtureV5 from '../../../contracts/analysis/analysis_summary.v5.json'
import { ANALYSIS_SUMMARY_SCHEMA_VERSION, readAnalysisSummary } from '../analysisSummary'
import {
  formatFailureNoteDetail,
  formatFailureNoteSummary,
  formatProvenanceDetail,
  formatProvenanceShare,
  formatProvenanceSummary,
  scoreComparisonIssue,
} from '../analysisSummaryCompat'

describe('readAnalysisSummary', () => {
  it('normalizes unknown input to safe defaults', () => {
    const s = readAnalysisSummary(undefined)
    expect(s.formScore).toBeNull()
    expect(s.overallRating).toBeNull()
    expect(s.confidence).toBeNull()
    expect(s.confidenceKind).toBeNull()
    expect(s.poseConfidence).toBeNull()
    expect(s.averageScore).toBeNull()
    expect(s.successRate).toBeNull()
    expect(s.narrative).toBe('')
    expect(s.scopeNote).toBeNull()
    expect(s.angle).toBeNull()
    expect(s.angleSource).toBeNull()
    expect(s.recommendedAngles).toEqual([])
    expect(s.strengths).toEqual([])
    expect(s.focusAreas).toEqual([])
    expect(s.keyInsights).toEqual([])
    expect(s.tacticalSummary).toBeNull()
    expect(s.priorityDrill).toBeNull()
    expect(s.shotEvents).toEqual([])
    expect(s.findings).toEqual([])
    expect(s.sessionMetrics).toEqual([])
    expect(s.proStats).toBeNull()
    expect(s.criteriaRegistry).toEqual([])
    expect(s.failures).toEqual([])
    expect(s.qualityIssues).toEqual([])
    expect(s.needsReview).toBe(false)
    expect(s.eventCounts).toEqual({ confirmed: null, candidate: 0, uncertain: 0 })
    expect(s.provenance).toBeNull()
    expect(s.movementMap).toBeNull()
  })

  it('reads semantic fields used across surfaces', () => {
    const s = readAnalysisSummary({
      sport: 'tennis',
      form_score: 7.24,
      overall_rating: 'good',
      confidence: 0.815,
      confidence_kind: 'event',
      pose_confidence: 0.7,
      average_score: 6.66,
      success_rate: 0.5,
      summary: '  Solid session.  ',
      scope_note: 'Serve only',
      angle: 'side',
      angle_source: 'declared',
      recommended_angles: [
        { id: 'rear', label: 'Rear', description: 'See toss' },
        { id: 'front', label: 'Front', description: '' },
        { id: '', label: '', description: '' },
      ],
      strengths: ['Balance', '', 1],
      top_tips: ['Toss', null],
      key_insights: ['Insight'],
      tactical_summary: 'Tactical',
      priority_drill: 'Wall drill',
      needs_review: true,
      quality: { needs_review: false, issues: ['view_unverified', '', 2] },
      event_detection: {
        confirmed: 3,
        candidate: 2,
        uncertain: 1,
        rejected: 4,
        method: 'm',
        validation_status: 'v',
        note: 'n',
      },
      composite: {
        coverage: 0.8,
        scored_events: 2,
        considered_events: 3,
        minimum_coverage: 0.6,
        method: 'weighted',
        status: 'experimental_unvalidated',
        reason: 'low coverage',
      },
      provenance: {
        engine: 'eng',
        model: 'm1',
        analysis_prompt: 'p',
        analyzed_at: '2026-01-01T00:00:00Z',
        sport: 'tennis',
        sport_pack_version: 2,
      },
    })

    expect(s.sport).toBe('tennis')
    expect(s.formScore).toBe(7.24)
    expect(s.overallRating).toBe('good')
    expect(s.confidence).toBe(0.815)
    expect(s.confidenceKind).toBe('event')
    expect(s.poseConfidence).toBe(0.7)
    expect(s.averageScore).toBe(6.66)
    expect(s.successRate).toBe(0.5)
    expect(s.narrative).toBe('Solid session.')
    expect(s.scopeNote).toBe('Serve only')
    expect(s.angle).toBe('side')
    expect(s.angleSource).toBe('declared')
    expect(s.recommendedAngles).toEqual(['Rear — See toss', 'Front'])
    expect(s.strengths).toEqual(['Balance'])
    expect(s.focusAreas).toEqual(['Toss'])
    expect(s.keyInsights).toEqual(['Insight'])
    expect(s.tacticalSummary).toBe('Tactical')
    expect(s.priorityDrill).toBe('Wall drill')
    expect(s.needsReview).toBe(true)
    expect(s.qualityIssues).toEqual(['view_unverified'])
    expect(s.eventCounts).toEqual({ confirmed: 3, candidate: 2, uncertain: 1 })
    expect(s.eventDetection).toMatchObject({
      rejected: 4,
      method: 'm',
      validationStatus: 'v',
      note: 'n',
    })
    expect(s.composite).toMatchObject({
      coverage: 0.8,
      scoredEvents: 2,
      consideredEvents: 3,
      minimumCoverage: 0.6,
      method: 'weighted',
      status: 'experimental_unvalidated',
      reason: 'low coverage',
    })
    expect(s.provenance).toEqual({
      engine: 'eng',
      model: 'm1',
      analysisPrompt: 'p',
      analyzedAt: '2026-01-01T00:00:00Z',
      sport: 'tennis',
      sportPackVersion: 2,
    })
  })

  it('builds confidence detail with pose confidence only when meaningful', () => {
    const base = { confidence: 0.8, confidence_kind: 'event', pose_confidence: 0.7 }
    expect(readAnalysisSummary(base).confidenceDetail).toBe('Event confidence 80% · pose 70%')
    expect(readAnalysisSummary({ ...base, pose_confidence: 0.805 }).confidenceDetail).toBe(
      'Event confidence 80%',
    )
    expect(
      readAnalysisSummary({ confidence: 0.8, confidence_kind: 'tracking', pose_confidence: 0.7 })
        .confidenceDetail,
    ).toBe('Tracking confidence 80%')
    expect(readAnalysisSummary({}).confidenceDetail).toBeNull()
  })

  it('normalizes failures and criteria registry', () => {
    const s = readAnalysisSummary({
      failures: [
        {
          code: 'F07_MISSED_CANDIDATE',
          stage: 'detect',
          retryable: true,
          message: 'm',
          detail: { unseen_candidates: [1, 2] },
        },
        { code: 'X', message: '', stage: 's', retryable: false },
        'bad',
      ],
      criteria_registry: [
        {
          criterion_id: 'CR_01',
          engine_key: 'knee',
          label: 'Knee',
          evidence_type: 'measured',
          validation_status: 'proposed',
          implementation: 'partial',
          measurement_type: 'angle',
          calibration: 'cam',
          allowed_views: ['side', ''],
          phase_scope: ['contact'],
          required_landmarks: ['hip'],
          required_objects: [],
          quality_gate: 'q',
          paper_definition: 'paper',
          implementation_note: 'note',
        },
        null,
      ],
    })

    expect(s.failures).toHaveLength(2)
    expect(s.failures[0]).toMatchObject({
      code: 'F07_MISSED_CANDIDATE',
      stage: 'detect',
      retryable: true,
      message: 'm',
      unseenCandidates: 2,
    })
    expect(s.criteriaRegistry).toHaveLength(1)
    expect(s.criteriaRegistry[0]).toMatchObject({
      criterionId: 'CR_01',
      engineKey: 'knee',
      label: 'Knee',
      evidenceType: 'measured',
      validationStatus: 'proposed',
      implementation: 'partial',
      measurementType: 'angle',
      calibration: 'cam',
      allowedViews: ['side'],
      phaseScope: ['contact'],
      requiredLandmarks: ['hip'],
      requiredObjects: [],
      qualityGate: 'q',
      paperDefinition: 'paper',
      implementationNote: 'note',
    })
  })

  it('preserves shot events and findings as typed arrays', () => {
    const shotEvents = [{ timestamp: 1, event_type: 'serve', form_score: 8, feedback: 'ok' }]
    const findings = [{ id: 'f1', category: 'form' }]
    const s = readAnalysisSummary({ shot_events: shotEvents, findings })
    expect(s.shotEvents).toEqual(shotEvents)
    expect(s.findings).toEqual(findings)
  })

  it('accepts SummaryCarrier-like input', () => {
    const s = readAnalysisSummary({ summary_json: { form_score: 5 } })
    expect(s.formScore).toBe(5)
  })

  it('accepts a JSON-string summary blob (legacy/stored payload)', () => {
    const s = readAnalysisSummary(
      JSON.stringify({
        form_score: 6.5,
        shot_events: [{ timestamp: 1 }],
        event_detection: { confirmed: 1, candidate: 0, uncertain: 0 },
      }),
    )
    expect(s.formScore).toBe(6.5)
    expect(s.shotEvents).toEqual([{ timestamp: 1 }])
    expect(s.eventCounts.confirmed).toBe(1)
  })

  it('accepts a carrier whose summary_json is a JSON string', () => {
    const s = readAnalysisSummary({
      summary_json: JSON.stringify({ form_score: 4, total_events: 2 }),
    })
    expect(s.formScore).toBe(4)
    expect(s.eventCounts.confirmed).toBe(2)
  })

  it('reads a valid movement map and rejects malformed grids', () => {
    const map = {
      scope: 'image_frame',
      basis: 'hip_foot_midpoint',
      sport: 'basketball',
      action_id: 'free_throw',
      cols: 2,
      rows: 2,
      grid: [
        [0, 3],
        [1, 0],
      ],
      samples: 4,
      coverage: 0.8,
      time_range: [0.5, 3.2],
      camera_motion: 'static',
      available: true,
      aspect: 1.7778,
      note: 'Frame-space only.',
      focus: {
        basis: 'wrist',
        label: 'Wrist path (release)',
        landmark: 16,
        grid: [
          [1, 0],
          [0, 2],
        ],
        samples: 3,
      },
    }
    const s = readAnalysisSummary({ movement_map: map })
    expect(s.movementMap).toMatchObject({
      scope: 'image_frame',
      basis: 'hip_foot_midpoint',
      sport: 'basketball',
      actionId: 'free_throw',
      cols: 2,
      rows: 2,
      grid: [
        [0, 3],
        [1, 0],
      ],
      samples: 4,
      coverage: 0.8,
      timeRange: [0.5, 3.2],
      cameraMotion: 'static',
      available: true,
      aspect: 1.7778,
      note: 'Frame-space only.',
      focus: {
        basis: 'wrist',
        label: 'Wrist path (release)',
        landmark: 16,
        grid: [
          [1, 0],
          [0, 2],
        ],
        samples: 3,
      },
    })

    expect(readAnalysisSummary({ movement_map: { ...map, grid: [[0, 3]] } }).movementMap).toBeNull()
    expect(
      readAnalysisSummary({
        movement_map: {
          ...map,
          grid: [
            [0, -1],
            [1, 0],
          ],
        },
      }).movementMap,
    ).toBeNull()
    expect(readAnalysisSummary({ movement_map: { ...map, cols: 0 } }).movementMap).toBeNull()
    expect(readAnalysisSummary({ movement_map: { ...map, rows: 65 } }).movementMap).toBeNull()
    expect(readAnalysisSummary({ movement_map: 'bad' }).movementMap).toBeNull()

    // Untrusted camera_motion is normalized to the engine's three states.
    const proto = readAnalysisSummary({ movement_map: { ...map, camera_motion: '__proto__' } })
    expect(proto.movementMap?.cameraMotion).toBe('unknown')
    expect(
      readAnalysisSummary({ movement_map: { ...map, camera_motion: 'constructor' } }).movementMap
        ?.cameraMotion,
    ).toBe('unknown')
    expect(
      readAnalysisSummary({ movement_map: { ...map, camera_motion: 'PANNING' } }).movementMap
        ?.cameraMotion,
    ).toBe('unknown')

    const malformedFocus = readAnalysisSummary({
      movement_map: { ...map, focus: { label: '', grid: [[0]] } },
    })
    expect(malformedFocus.movementMap).not.toBeNull()
    expect(malformedFocus.movementMap?.focus).toBeNull()
  })

  it('defaults a withheld movement map to unavailable when camera motion is panning', () => {
    const s = readAnalysisSummary({
      movement_map: {
        cols: 1,
        rows: 1,
        grid: [[2]],
        camera_motion: 'panning',
      },
    })
    expect(s.movementMap?.available).toBe(false)
    expect(s.movementMap?.cameraMotion).toBe('panning')
  })
})

describe('analysisSummaryCompat', () => {
  it('formats failures per-surface drift', () => {
    const failure = {
      code: 'F07_MISSED_CANDIDATE',
      stage: 'detect',
      retryable: true,
      message: 'msg',
      unseenCandidates: 2,
      detail: { unseen_candidates: [1, 2], extra: 'x' },
    }
    expect(formatFailureNoteSummary(failure)).toBe(
      'F07_MISSED_CANDIDATE · detect: 2 candidate moments not shown for model review — msg · retryable',
    )
    expect(formatFailureNoteDetail(failure)).toBe(
      'F07_MISSED_CANDIDATE · detect: 2 candidate moments not shown for model review — msg · retryable · extra=x',
    )
  })

  it('formats provenance per-surface drift', () => {
    const provenance = {
      engine: 'eng',
      model: 'm1',
      analysisPrompt: 'p',
      analyzedAt: '2026-01-01T00:00:00Z',
      sport: 'tennis',
      sportPackVersion: 2,
    }
    expect(formatProvenanceSummary(provenance)).toBe(
      'engine eng · analyzed 2026-01-01T00:00:00Z · pack v2',
    )
    expect(formatProvenanceDetail(provenance)).toBe(
      'engine eng · prompt p · analyzed 2026-01-01T00:00:00Z · sport tennis · pack v2',
    )
    expect(
      formatProvenanceShare(provenance, {
        fallbackModel: null,
        fallbackSport: null,
        fallbackSportPackVersion: null,
        formatDate: (v) => `FMT(${v})`,
      }),
    ).toBe(
      'model m1 · engine eng · prompt p · analyzed FMT(2026-01-01T00:00:00Z) · sport tennis · pack v2',
    )
  })
})

describe('analysis summary contract fixture (v5)', () => {
  it('normalizes the shared engine/web fixture through readAnalysisSummary', () => {
    const summary = readAnalysisSummary(fixtureV5)

    expect(summary.schemaVersion).toBe(ANALYSIS_SUMMARY_SCHEMA_VERSION)
    expect(summary.sport).toBe('basketball')
    expect(summary.formScore).toBe(7.2)
    expect(summary.overallRating).toBe('Good')
    expect(summary.narrative).toBe('Solid session with consistent release mechanics.')
    expect(summary.strengths).toEqual(['Release height', 'Balance'])
    expect(summary.focusAreas).toEqual(['Keep elbow tucked', 'Follow through higher'])
    expect(summary.priorityDrill).toBe('Wall form shooting')
    expect(summary.shotEvents).toHaveLength(1)
    expect(summary.findings).toHaveLength(1)
    expect(summary.sessionMetrics).toHaveLength(1)
    expect(summary.criteriaRegistry).toHaveLength(1)
    expect(summary.eventDetection?.method).toBe('motion_peak_plus_model_review')
    expect(summary.composite?.status).toBe('experimental_unvalidated')
    expect(summary.provenance?.engine).toBe('0.2.0')
    expect(summary.needsReview).toBe(false)
  })
})

describe('score comparison', () => {
  const comparable = readAnalysisSummary({
    form_score: 7,
    sport: 'basketball',
    sport_pack_version: 1,
    angle: 'side',
    angle_source: 'declared',
    shot_events: [{ event_state: 'confirmed', event_type: 'free_throw', form_score: 7 }],
    event_detection: { method: 'motion_peak_plus_model_review', candidate: 0, uncertain: 0 },
    composite: { coverage: 0.9, minimum_coverage: 0.65, method: 'weighted_ideal_ranges_v1' },
  })

  it('allows descriptive score differences for comparable evidence', () => {
    expect(scoreComparisonIssue(comparable, comparable, 'athlete', 'athlete')).toBeNull()
  })

  it('withholds score differences across athletes, actions, views, packs and partial reviews', () => {
    expect(scoreComparisonIssue(comparable, comparable, 'athlete', 'other')).toMatch(/same roster/)
    const changedAction = {
      ...comparable,
      shotEvents: comparable.shotEvents.map((event) => ({ ...event, event_type: 'layup' })),
    }
    const differing = [
      changedAction,
      { ...comparable, angle: 'front' },
      { ...comparable, angleSource: 'detected' },
      { ...comparable, sportPackVersionRaw: 2 },
      { ...comparable, needsReview: true },
    ]
    for (const other of differing) {
      expect(scoreComparisonIssue(comparable, other, 'athlete', 'athlete')).toBeTruthy()
    }
  })
})
