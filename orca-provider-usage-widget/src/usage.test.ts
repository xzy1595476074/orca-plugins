import { assert, test } from 'orca/testing'
import {
  commandCodeOrigin,
  openCodeUsageUrl,
  parseCommandCode,
  parseOpenCodeUsage,
  sanitizeGoals,
  normalizeRefreshSeconds,
  normalizeBaseUrl
} from './usage'

test('parses OpenCode usage payload with missing fields tolerated', () => {
  const windows = parseOpenCodeUsage({
    usage: {
      rolling: { percent: '12.5', resetsAt: '2026-12-22T00:00:00Z' },
      weekly: { percent: 55, resetsAt: '2026-12-28T00:00:00Z' },
      monthly: { percent: 81 }
    }
  })
  assert.equal(windows?.length, 3)
  assert.equal(windows?.[0]?.percent, 12.5)
  assert.equal(windows?.[1]?.periodDays, 7)
  assert.equal(windows?.[2]?.periodDays, 30)
  assert.equal(parseOpenCodeUsage({ usage: {} }), undefined)
  assert.equal(parseOpenCodeUsage(null), undefined)
})

test('parses Command Code credits, summary and subscriptions', () => {
  const parsed = parseCommandCode(
    {
      credits: { monthlyCredits: 20 },
      windowLimits: {
        fiveHour: { used: 10, cap: 40, resetAt: 1766400000000, exceeded: false },
        weekly: { used: 50, cap: 100, resetAt: 1766800000000, exceeded: true }
      }
    },
    { totalMonthlyCredits: 80 },
    {
      data: {
        planId: 'commandcode-pro',
        currentPeriodStart: '2026-12-01T00:00:00Z',
        currentPeriodEnd: '2026-12-31T00:00:00Z'
      }
    }
  )
  assert.equal(parsed.windows.length, 3)
  assert.equal(parsed.windows[0]?.percent, 25)
  assert.equal(parsed.windows[1]?.providerStatus, 'exceeded')
  assert.equal(parsed.windows[2]?.percent, 80)
  assert.equal(parsed.windows[2]?.periodDays, 30)
  assert.deepEqual(parsed.extras, [
    { label: '剩余额度', value: '$20.00' },
    { label: '套餐', value: 'Pro' }
  ])
})

test('handles missing monthly summary with note instead of fake percent', () => {
  const parsed = parseCommandCode(
    {
      credits: { monthlyCredits: 20 },
      windowLimits: { fiveHour: { used: 1, cap: 4 }, weekly: { used: 2, cap: 10 } }
    },
    undefined,
    undefined
  )
  assert.equal(parsed.windows.length, 2)
  assert.ok(parsed.note && parsed.note.includes('本月'))
})

test('normalizes URLs and settings safely', () => {
  assert.equal(openCodeUsageUrl('https://opencode.ai/zen/go'), 'https://opencode.ai/zen/go/v1/usage')
  assert.equal(openCodeUsageUrl('https://proxy.example/v1'), 'https://proxy.example/v1/usage')
  assert.equal(openCodeUsageUrl('https://proxy.example/v1/usage/'), 'https://proxy.example/v1/usage')
  assert.equal(commandCodeOrigin('https://api.commandcode.ai/some/path'), 'https://api.commandcode.ai')
  assert.equal(normalizeBaseUrl('https://a.example/x/', 'https://fallback'), 'https://a.example/x')
  assert.equal(normalizeBaseUrl('not a url', 'https://fallback'), 'https://fallback')
  assert.equal(normalizeRefreshSeconds(5), 15)
  assert.equal(normalizeRefreshSeconds(99999), 3600)
  assert.deepEqual(sanitizeGoals({ 'opencode.rolling': 80, 'commandcode.weekly': '55.555', 'bad.key': 4, 'opencode.monthly': 140 }), {
    'opencode.rolling': 80,
    'commandcode.weekly': 55.56
  })
})
