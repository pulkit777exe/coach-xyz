// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, test, vi } from 'vitest'
import { VideoPlayer } from '@/components/VideoPlayer'
import type { ShotEvent } from '@/types'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

vi.mock('@/lib/scan', () => ({ getDownloadUrl: () => '/api/download/test' }))

describe('VideoPlayer', () => {
  test('keeps native controls accessible and seeks the review timeline while paused', () => {
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    const candidate = {
      timestamp: 2,
      event_type: 'other',
      event_state: 'candidate',
      form_score: 9,
    } as ShotEvent
    try {
      act(() => root.render(<VideoPlayer jobId="test" shotEvents={[candidate]} />))
      const video = container.querySelector('video')!
      Object.defineProperty(video, 'duration', { configurable: true, value: 8 })
      act(() => video.dispatchEvent(new Event('loadedmetadata')))
      const slider = container.querySelector<HTMLInputElement>(
        'input[aria-label="Video timeline"]',
      )!

      expect(video.controls).toBe(true)
      expect(container.querySelector('canvas')).toBeNull()
      expect(video.parentElement?.contains(slider)).toBe(false)
      expect(
        container.querySelector('button[aria-label*="Unreviewed candidate at 2.0 seconds"]'),
      ).toBeTruthy()
      expect(container.textContent).not.toContain('9/10')

      act(() => {
        slider.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
      })
      expect(video.currentTime).toBe(5)
      expect(video.paused).toBe(true)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})
