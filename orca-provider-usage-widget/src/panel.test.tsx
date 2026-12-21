// Panel tests run against mocked panel requests; the real worker is covered in worker.test.ts.
import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'
import type { ConfigState, ProviderUsage } from './protocol'

const baseConfig: ConfigState = {
  opencodeBaseUrl: 'https://opencode.ai/zen/go',
  commandcodeBaseUrl: 'https://api.commandcode.ai',
  refreshSeconds: 60,
  hasOpenCodeKey: true,
  opencodeKeyHint: '…1234',
  hasCommandCodeKey: false,
  commandcodeKeyHint: '',
  secretsProtection: 'os-keyring',
  goals: { 'opencode.rolling': 70 }
}

const okUsage: ProviderUsage[] = [
  {
    provider: 'opencode',
    providerLabel: 'OpenCode Go',
    status: 'ok',
    fetchedAt: 1766300000000,
    source: 'https://opencode.ai/zen/go/v1/usage',
    extras: [],
    windows: [
      { id: 'rolling', label: '滚动窗口', unit: 'percent', used: 30, limit: 100, percent: 30 },
      { id: 'weekly', label: '本周', unit: 'percent', used: 55, limit: 100, percent: 55, periodDays: 7, resetsAt: '2026-12-28T00:00:00Z' },
      { id: 'monthly', label: '本月', unit: 'percent', used: 75, limit: 100, percent: 75, periodDays: 30 }
    ]
  },
  {
    provider: 'commandcode',
    providerLabel: 'Command Code',
    status: 'missing_key',
    message: '未配置 Command Code API Key。请在「设置」页填写后刷新。',
    fetchedAt: 1766300000000,
    windows: [],
    extras: []
  }
]

test('renders official usage windows and local goal markers without errors', async () => {
  const host = mockHost({
    requests: {
      'config.get': () => baseConfig,
      'usage.get': () => ({ results: okUsage, fetchedAt: 1766300000000, goals: baseConfig.goals }),
      'goals.save': ({ goals }: { goals: Record<string, number> }) => ({ goals })
    }
  })
  const view = await mount(panel, { host })
  assert.equal(view.find({ text: 'Provider Usage' }) ? true : false, true)
  assert.equal(view.find({ text: '滚动窗口' }) ? true : false, true)
  assert.equal(view.find({ text: '目标 70%' }) ? true : false, true)
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})

test('shows missing key guidance and lets the user switch to settings', async () => {
  const host = mockHost({
    requests: {
      'config.get': () => ({ ...baseConfig, hasOpenCodeKey: false, hasCommandCodeKey: false, opencodeKeyHint: '' }),
      'usage.get': () => ({
        results: okUsage.map((item) => (item.provider === 'opencode' ? { ...item, status: 'missing_key', windows: [], extras: [] } : item)),
        fetchedAt: Date.now(),
        goals: {}
      }),
      'secret.save': ({ provider, apiKey }: { provider: string; apiKey: string }) => ({ ...baseConfig, hasOpenCodeKey: provider === 'opencode' && apiKey.length > 0 })
    }
  })
  const view = await mount(panel, { host })
  assert.ok(view.find({ text: '去设置填写' }))
  await view.press({ text: '去设置填写' })
  assert.ok(view.find({ label: 'OpenCode Go API Key' }))
  assert.ok(view.find({ label: 'Command Code API Key' }))
  assert.ok(view.find({ label: 'OpenCode Go Base URL' }))
  assert.ok(view.find({ text: '保存配置' }))
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.refusals, [])
  await view.unmount()
})
