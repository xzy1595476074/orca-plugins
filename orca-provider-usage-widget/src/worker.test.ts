// Worker tests: credentials stay in the worker, usage parsing uses mocked fetch responses only.
import { assert, mockHost, mountWorker, test } from 'orca/testing'
import * as main from './worker'

type FetchCall = { url: string; init?: RequestInit }
const realFetch = globalThis.fetch

function fakeResponse(status: number, body: unknown): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body))
  } as unknown as Response
}

function withMockFetch(routes: Record<string, { status: number; body: unknown }>, calls: FetchCall[]): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    calls.push({ url, init })
    const route = routes[url]
    if (!route) return fakeResponse(404, { error: 'not found' })
    return fakeResponse(route.status, route.body)
  }) as typeof fetch
}

test('missing keys return explicit missing_key state without calling fetch', async () => {
  let called = 0
  globalThis.fetch = (async () => {
    called += 1
    return fakeResponse(500, {})
  }) as typeof fetch
  const host = mockHost({ secrets: {} })
  const worker = await mountWorker(main, { host })
  const config = await worker.request('config.get')
  assert.equal(config.hasOpenCodeKey, false)
  assert.equal(config.hasCommandCodeKey, false)
  const usage = await worker.request('usage.get', { force: true })
  assert.equal(called, 0)
  assert.equal(usage.results[0]?.status, 'missing_key')
  assert.equal(usage.results[1]?.status, 'missing_key')
  await worker.deactivate()
})

test('fetches both official usage endpoints with worker-only keys', async () => {
  const calls: FetchCall[] = []
  withMockFetch(
    {
      'https://opencode.ai/zen/go/v1/usage': {
        status: 200,
        body: {
          usage: {
            rolling: { percent: 12.5, resetsAt: '2026-12-22T00:00:00Z' },
            weekly: { percent: 55, resetsAt: '2026-12-28T00:00:00Z' },
            monthly: { percent: 81 }
          }
        }
      },
      'https://api.commandcode.ai/alpha/billing/credits': {
        status: 200,
        body: {
          credits: { monthlyCredits: 20 },
          windowLimits: {
            fiveHour: { used: 10, cap: 40, resetAt: 1766400000000 },
            weekly: { used: 50, cap: 100, resetAt: 1766800000000 }
          }
        }
      },
      'https://api.commandcode.ai/alpha/usage/summary': { status: 200, body: { totalMonthlyCredits: 80 } },
      'https://api.commandcode.ai/alpha/billing/subscriptions': {
        status: 200,
        body: {
          data: {
            planId: 'commandcode-goat',
            currentPeriodStart: '2026-12-01T00:00:00Z',
            currentPeriodEnd: '2026-12-31T00:00:00Z'
          }
        }
      }
    },
    calls
  )
  const host = mockHost({
    secrets: { 'opencode-go-api-key': 'test-secret-oc-1234', 'command-code-api-key': 'test-secret-cc-5678' },
    settings: { opencodeBaseUrl: 'https://opencode.ai/zen/go', commandcodeBaseUrl: 'https://api.commandcode.ai', refreshSeconds: 30 }
  })
  const worker = await mountWorker(main, { host })
  const config = await worker.request('config.get')
  assert.equal(config.hasOpenCodeKey, true)
  assert.equal(config.opencodeKeyHint, '…1234')
  assert.equal(config.goals && Object.keys(config.goals).length, 0)

  const usage = await worker.request('usage.get', { force: true })
  assert.equal(calls.length, 4)
  assert.equal(usage.results[0]?.status, 'ok')
  assert.equal(usage.results[0]?.windows[0]?.percent, 12.5)
  assert.equal(usage.results[1]?.status, 'ok')
  assert.equal(usage.results[1]?.windows[0]?.percent, 25)
  assert.equal(usage.results[1]?.windows[1]?.percent, 50)
  assert.equal(usage.results[1]?.windows[2]?.percent, 80)
  assert.equal(usage.results[1]?.extras[1]?.value, 'GOAT')
  const serialized = JSON.stringify(usage)
  assert.equal(serialized.includes('test-secret-oc-1234'), false)
  assert.equal(serialized.includes('test-secret-cc-5678'), false)
  await worker.deactivate()
})

test('config save, secret save/clear and goals stay local and sanitized', async () => {
  globalThis.fetch = realFetch
  const host = mockHost({ secrets: {} })
  const worker = await mountWorker(main, { host })
  const cfg = await worker.request('config.save', {
    opencodeBaseUrl: 'https://proxy.example/v1/',
    commandcodeBaseUrl: '',
    refreshSeconds: 45
  })
  assert.equal(cfg.opencodeBaseUrl, 'https://proxy.example/v1')
  assert.equal(cfg.commandcodeBaseUrl, 'https://api.commandcode.ai')
  assert.equal(cfg.refreshSeconds, 45)

  const afterSecret = await worker.request('secret.save', { provider: 'opencode', apiKey: 'oc-key-abcd' })
  assert.equal(afterSecret.hasOpenCodeKey, true)
  assert.equal(afterSecret.opencodeKeyHint, '…abcd')
  assert.equal(afterSecret.hasCommandCodeKey, false)
  assert.equal(JSON.stringify(afterSecret).includes('oc-key-abcd'), false)
  assert.equal(host.data().secrets['opencode-go-api-key'], 'oc-key-abcd')

  const cleared = await worker.request('secret.clear', { provider: 'opencode' })
  assert.equal(cleared.hasOpenCodeKey, false)

  const goals = await worker.request('goals.save', { goals: { 'opencode.rolling': 80, 'commandcode.monthly': 120, 'bad': 1 } })
  assert.deepEqual(goals.goals, { 'opencode.rolling': 80 })
  assert.deepEqual((await worker.request('config.get')).goals, { 'opencode.rolling': 80 })
  assert.deepEqual(worker.refusals, [])
  await worker.deactivate()
})
