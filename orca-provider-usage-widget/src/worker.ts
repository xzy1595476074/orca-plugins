// The plugin worker owns all credential access and outbound HTTP calls.
// The panel only receives sanitized usage data, config hints and local goals.
import type { OrcaWorkerApi } from 'orca/worker'
import {
  DEFAULT_COMMANDCODE_BASE_URL,
  DEFAULT_OPENCODE_BASE_URL,
  DEFAULT_REFRESH_SECONDS,
  PROVIDER_LABELS,
  SECRET_NAMES,
  type ConfigState,
  type GoalMap,
  type ProviderId,
  type ProviderUsage,
  type SecretsProtection
} from './protocol'
import {
  commandCodeOrigin,
  errorResult,
  errorText,
  missingKeyResult,
  normalizeBaseUrl,
  normalizeRefreshSeconds,
  okResult,
  openCodeUsageUrl,
  parseCommandCode,
  parseOpenCodeUsage,
  sanitizeGoals,
  validateBaseUrl
} from './usage'

const FETCH_TIMEOUT_MS = 15_000
const CACHE_MS = 30_000
const GOALS_KEY = 'goals'

type CachedUsage = { time: number; result: ProviderUsage }
const cache = new Map<ProviderId, CachedUsage>()

function authHeaders(key: string): Record<string, string> {
  return { authorization: `Bearer ${key}`, accept: 'application/json' }
}

type FetchResult = { ok: boolean; status: number; data?: unknown; error?: string }

async function fetchJson(url: string, key: string): Promise<FetchResult> {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: authHeaders(key),
      redirect: 'follow',
      signal: controller.signal
    })
    const bodyText = await response.text()
    let data: unknown
    try {
      data = bodyText.length > 0 ? JSON.parse(bodyText) : undefined
    } catch {
      data = undefined
    }
    return { ok: response.ok, status: response.status, data }
  } catch (error) {
    const name = error && typeof error === 'object' && 'name' in error ? String((error as { name?: unknown }).name) : ''
    return { ok: false, status: 0, error: name === 'AbortError' ? '请求超时' : errorText(error) }
  } finally {
    clearTimeout(timer)
  }
}

async function readProviderSecret(orca: OrcaWorkerApi, provider: ProviderId): Promise<string | null> {
  try {
    const value = await orca.secrets.get(SECRET_NAMES[provider])
    return typeof value === 'string' && value.length > 0 ? value : null
  } catch {
    return null
  }
}

async function readProtection(orca: OrcaWorkerApi): Promise<SecretsProtection> {
  try {
    const result = await orca.host.call('secrets.protection' as never, {} as never)
    const status = result && typeof result === 'object' && 'status' in result ? (result as { status?: unknown }).status : undefined
    return status === 'os-keyring' || status === 'unavailable' ? status : 'unknown'
  } catch {
    return 'unknown'
  }
}

function keyHint(key: string | null): string {
  if (!key) return ''
  if (key.length <= 4) return '****'
  return `…${key.slice(-4)}`
}

async function readGoals(orca: OrcaWorkerApi): Promise<GoalMap> {
  try {
    const value = await orca.storage.get(GOALS_KEY)
    return sanitizeGoals(value)
  } catch {
    return {}
  }
}

async function readSettings(orca: OrcaWorkerApi): Promise<{ opencodeBaseUrl: string; commandcodeBaseUrl: string; refreshSeconds: number }> {
  const [rawO, rawC, rawR] = await Promise.all([
    orca.settings.get('opencodeBaseUrl').catch(() => undefined),
    orca.settings.get('commandcodeBaseUrl').catch(() => undefined),
    orca.settings.get('refreshSeconds').catch(() => undefined)
  ])
  return {
    opencodeBaseUrl: normalizeBaseUrl(rawO, DEFAULT_OPENCODE_BASE_URL),
    commandcodeBaseUrl: normalizeBaseUrl(rawC, DEFAULT_COMMANDCODE_BASE_URL),
    refreshSeconds: normalizeRefreshSeconds(rawR)
  }
}

async function readConfig(orca: OrcaWorkerApi): Promise<ConfigState> {
  const [settings, opencodeKey, commandcodeKey, protection, goals] = await Promise.all([
    readSettings(orca),
    readProviderSecret(orca, 'opencode'),
    readProviderSecret(orca, 'commandcode'),
    readProtection(orca),
    readGoals(orca)
  ])
  return {
    ...settings,
    hasOpenCodeKey: opencodeKey !== null,
    opencodeKeyHint: keyHint(opencodeKey),
    hasCommandCodeKey: commandcodeKey !== null,
    commandcodeKeyHint: keyHint(commandcodeKey),
    secretsProtection: protection,
    goals
  }
}

async function fetchOpenCode(orca: OrcaWorkerApi, key: string, baseUrl: string): Promise<ProviderUsage> {
  const url = openCodeUsageUrl(baseUrl)
  const result = await fetchJson(url, key)
  if (!result.ok) {
    const detail = result.error ?? (result.status ? `HTTP ${result.status}` : '请求失败')
    return errorResult('opencode', PROVIDER_LABELS.opencode, `读取 OpenCode Go 用量失败：${detail}`, url)
  }
  if (result.data === null || typeof result.data !== 'object') {
    return errorResult('opencode', PROVIDER_LABELS.opencode, 'OpenCode Go 接口未返回 JSON 对象', url)
  }
  const windows = parseOpenCodeUsage(result.data)
  if (!windows || windows.length === 0) {
    return errorResult('opencode', PROVIDER_LABELS.opencode, '接口返回 200，但没有 rolling/weekly/monthly 用量字段', url)
  }
  return okResult('opencode', PROVIDER_LABELS.opencode, windows, [], url)
}

async function fetchCommandCode(orca: OrcaWorkerApi, key: string, baseUrl: string): Promise<ProviderUsage> {
  let origin: string
  try {
    origin = commandCodeOrigin(baseUrl)
  } catch (error) {
    return errorResult('commandcode', PROVIDER_LABELS.commandcode, `Command Code Base URL 无效：${errorText(error)}`)
  }
  const creditsUrl = `${origin}/alpha/billing/credits`
  const summaryUrl = `${origin}/alpha/usage/summary`
  const subscriptionUrl = `${origin}/alpha/billing/subscriptions`
  const [creditsResult, summaryResult, subscriptionResult] = await Promise.all([
    fetchJson(creditsUrl, key),
    fetchJson(summaryUrl, key),
    fetchJson(subscriptionUrl, key)
  ])

  if (!creditsResult.ok || creditsResult.data === null || typeof creditsResult.data !== 'object') {
    const detail = creditsResult.error ?? `HTTP ${creditsResult.status || 'error'}`
    return errorResult('commandcode', PROVIDER_LABELS.commandcode, `Command Code 额度接口返回 ${detail}。`, creditsUrl)
  }
  const parsed = parseCommandCode(
    creditsResult.data,
    summaryResult.ok ? summaryResult.data : undefined,
    subscriptionResult.ok ? subscriptionResult.data : undefined
  )
  if (parsed.windows.length === 0) {
    return errorResult(
      'commandcode',
      PROVIDER_LABELS.commandcode,
      'Command Code 额度接口没有返回可用的 5 小时/周/月数据。',
      creditsUrl,
      parsed.extras,
      parsed.note
    )
  }
  return okResult('commandcode', PROVIDER_LABELS.commandcode, parsed.windows, parsed.extras, creditsUrl, parsed.note)
}

async function fetchProvider(orca: OrcaWorkerApi, provider: ProviderId, force: boolean): Promise<ProviderUsage> {
  const cached = cache.get(provider)
  if (!force && cached && Date.now() - cached.time < CACHE_MS) return cached.result

  const settings = await readSettings(orca)
  const key = await readProviderSecret(orca, provider)
  let result: ProviderUsage
  if (!key) {
    result = missingKeyResult(provider, PROVIDER_LABELS[provider])
  } else if (provider === 'opencode') {
    result = await fetchOpenCode(orca, key, settings.opencodeBaseUrl)
  } else {
    result = await fetchCommandCode(orca, key, settings.commandcodeBaseUrl)
  }
  result.fetchedAt = Date.now()
  cache.set(provider, { time: Date.now(), result })
  return result
}

export default function activate(orca: OrcaWorkerApi): void {
  orca.panels.handle('usage.get', async ({ force }) => {
    const results = await Promise.all([
      fetchProvider(orca, 'opencode', force === true),
      fetchProvider(orca, 'commandcode', force === true)
    ])
    return { results, fetchedAt: Date.now(), goals: await readGoals(orca) }
  })

  orca.panels.handle('config.get', async () => readConfig(orca))

  orca.panels.handle('config.save', async ({ opencodeBaseUrl, commandcodeBaseUrl, refreshSeconds }) => {
    const nextOpenCode = validateBaseUrl(opencodeBaseUrl) || DEFAULT_OPENCODE_BASE_URL
    const nextCommandCode = validateBaseUrl(commandcodeBaseUrl) || DEFAULT_COMMANDCODE_BASE_URL
    const nextRefresh = normalizeRefreshSeconds(refreshSeconds)
    await orca.settings.set('opencodeBaseUrl', nextOpenCode)
    await orca.settings.set('commandcodeBaseUrl', nextCommandCode)
    await orca.settings.set('refreshSeconds', nextRefresh)
    cache.clear()
    return readConfig(orca)
  })

  orca.panels.handle('secret.save', async ({ provider, apiKey }) => {
    if (provider !== 'opencode' && provider !== 'commandcode') throw new Error('未知的 provider')
    const trimmed = typeof apiKey === 'string' ? apiKey.trim() : ''
    if (!trimmed) throw new Error('API Key 不能为空')
    if (trimmed.length > 4096) throw new Error('API Key 过长')
    await orca.secrets.set(SECRET_NAMES[provider], trimmed)
    cache.delete(provider)
    return readConfig(orca)
  })

  orca.panels.handle('secret.clear', async ({ provider }) => {
    if (provider !== 'opencode' && provider !== 'commandcode') throw new Error('未知的 provider')
    try {
      await orca.secrets.delete(SECRET_NAMES[provider])
    } catch {
      // Already absent or keyring unavailable: treat as cleared for the UI.
    }
    cache.delete(provider)
    return readConfig(orca)
  })

  orca.panels.handle('goals.save', async ({ goals }) => {
    const clean = sanitizeGoals(goals)
    await orca.storage.set(GOALS_KEY, clean)
    return { goals: clean }
  })

  orca.log('Provider Usage worker ready')
}

export const DEFAULTS = { DEFAULT_OPENCODE_BASE_URL, DEFAULT_COMMANDCODE_BASE_URL, DEFAULT_REFRESH_SECONDS }
