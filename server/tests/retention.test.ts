import { afterEach, describe, expect, test } from 'bun:test'

import { retentionDays } from '../src/lib/analysisPolicy'
import { videoConversationRetentionDays } from '../src/lib/analyses'

function setEnv(value: string | undefined) {
  if (value === undefined) {
    delete (process.env as Record<string, string | undefined>).RETENTION_DAYS
  } else {
    process.env.RETENTION_DAYS = value
  }
}

function setVideoEnv(value: string | undefined) {
  if (value === undefined) {
    delete (process.env as Record<string, string | undefined>).VIDEO_CONVERSATION_RETENTION_DAYS
  } else {
    process.env.VIDEO_CONVERSATION_RETENTION_DAYS = value
  }
}

afterEach(() => {
  setEnv(undefined)
  setVideoEnv(undefined)
})

describe('retentionDays', () => {
  test('defaults to 365 days', () => {
    setEnv(undefined)
    expect(retentionDays()).toBe(365)
  })

  test('honors explicit values', () => {
    setEnv('90')
    expect(retentionDays()).toBe(90)
  })

  test('clamps to 30..3650 and falls back on garbage', () => {
    setEnv('1')
    expect(retentionDays()).toBe(30)
    setEnv('99999')
    expect(retentionDays()).toBe(3650)
    setEnv('abc')
    expect(retentionDays()).toBe(365)
  })
})

describe('videoConversationRetentionDays', () => {
  test('defaults to 90 days', () => {
    setVideoEnv(undefined)
    expect(videoConversationRetentionDays()).toBe(90)
  })

  test('honors explicit values', () => {
    setVideoEnv('45')
    expect(videoConversationRetentionDays()).toBe(45)
  })

  test('clamps to 7..3650 and falls back on garbage', () => {
    setVideoEnv('1')
    expect(videoConversationRetentionDays()).toBe(7)
    setVideoEnv('99999')
    expect(videoConversationRetentionDays()).toBe(3650)
    setVideoEnv('abc')
    expect(videoConversationRetentionDays()).toBe(90)
  })
})

describe('pruneOldVideoConversations wrapper', () => {
  test('returns count from prune function', async () => {
    const { pruneOldVideoConversations } = await import('../src/lib/workerJobs')
    expect(await pruneOldVideoConversations(async () => 3)).toBe(3)
  })

  test('swallows errors and returns 0', async () => {
    const { pruneOldVideoConversations } = await import('../src/lib/workerJobs')
    expect(
      await pruneOldVideoConversations(async () => {
        throw new Error('boom')
      }),
    ).toBe(0)
  })
})

describe('other retention defaults', () => {
  test('video registry defaults to 90 days', async () => {
    delete (process.env as Record<string, string | undefined>).VIDEO_REGISTRY_RETENTION_DAYS
    const { videoRegistryRetentionDays } = await import('../src/lib/registry')
    expect(videoRegistryRetentionDays()).toBe(90)
  })

  test('ai report jobs default to 30 days', async () => {
    delete (process.env as Record<string, string | undefined>).AI_REPORT_JOB_RETENTION_DAYS
    const { aiReportJobRetentionDays } = await import('../src/lib/aiReportData')
    expect(aiReportJobRetentionDays()).toBe(30)
  })

  test('notifications default to 180 days', async () => {
    delete (process.env as Record<string, string | undefined>).NOTIFICATION_RETENTION_DAYS
    const { notificationRetentionDays } = await import('../src/lib/notificationsStore')
    expect(notificationRetentionDays()).toBe(180)
  })
})
