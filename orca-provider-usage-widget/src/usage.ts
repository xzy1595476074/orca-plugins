// Pure parsing and formatting helpers shared by the worker and panel.
import type { GoalMap, ProviderId, ProviderUsage, UsageExtra, UsageWindow } from './protocol'
import { PROVIDER_LABELS } from './protocol'

export type WindowDef = { id: string; label: string; periodDays?: number }

export const WINDOW_DEFS: Record<ProviderId, WindowDef[]> = {
  opencode: [
    { id: 'rolling', label: '滚动窗口' },
    { id: 'weekly', label: '本周', periodDays: 7 },
    { id: 'monthly', label: '本月', periodDays: 30 }
  ],
  commandcode: [
    { id: 'five-hour', label: '5 小时' },
    { id: 'weekly', label: '本周', periodDays: 7 },
    { id: 'monthly', label: '本月' }
  ]
}

export function finite(value: unknown): number | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value)
    return Number.isFinite(n) ? n : undefined
  }
  return undefined
}

export function parsePercent(value: unknown): number | undefined {
  const n = finite(value)
  if (n === undefined || n < 0) return undefined
  return n
}

function percentWindow(
  id: string,
  label: string,
  entry: unknown,
  periodDays?: number,
  providerStatus?: 'ok' | 'exceeded'
): UsageWindow | undefined {
  const obj = entry !== null && typeof entry === 'object' ? (entry as Record<string, unknown>) : undefined
  const percent = parsePercent(obj?.percent)
  if (percent === undefined) return undefined
  const resets = typeof obj?.resetsAt === 'string' && obj.resetsAt.length > 0 ? obj.resetsAt : undefined
  return {
    id,
    label,
    unit: 'percent',
    used: percent,
    limit: 100,
    percent,
    ...(resets ? { resetsAt: resets } : {}),
    ...(periodDays === undefined ? {} : { periodDays }),
    ...(providerStatus ? { providerStatus } : {})
  }
}

export function parseOpenCodeUsage(data: unknown): UsageWindow[] | undefined {
  if (data === null || typeof data !== 'object') return undefined
  const root = data as Record<string, unknown>
  const usageRaw = root.usage !== undefined ? root.usage : root
  if (usageRaw === null || typeof usageRaw !== 'object') return undefined
  const usage = usageRaw as Record<string, unknown>
  const windows: UsageWindow[] = []
  const rolling = percentWindow('rolling', '滚动窗口', usage.rolling)
  if (rolling) windows.push(rolling)
  const weekly = percentWindow('weekly', '本周', usage.weekly, 7)
  if (weekly) windows.push(weekly)
  const monthly = percentWindow('monthly', '本月', usage.monthly, 30)
  if (monthly) windows.push(monthly)
  return windows.length > 0 ? windows : undefined
}

function commandCodePlanLabel(planId: unknown): string {
  if (typeof planId !== 'string' || planId.length === 0) return ''
  if (planId.includes('pro')) return 'Pro'
  if (planId.includes('goat')) return 'GOAT'
  if (planId.includes('max')) return 'Max'
  if (planId.includes('go')) return 'Go'
  return planId
}

function commandCodeResetIso(value: unknown): string | undefined {
  const number = finite(value)
  if (number !== undefined && number > 0) return new Date(number).toISOString()
  return typeof value === 'string' && value.length > 0 ? value : undefined
}

function commandCodePercent(used: unknown, cap: unknown): number | undefined {
  const amount = finite(used)
  const limit = finite(cap)
  if (amount === undefined || limit === undefined || limit <= 0) return undefined
  return (amount / limit) * 100
}

export type CommandCodeParse = { windows: UsageWindow[]; extras: UsageExtra[]; note?: string }

export function parseCommandCode(creditsData: unknown, summaryData: unknown, subscriptionData: unknown): CommandCodeParse {
  const windows: UsageWindow[] = []
  const extras: UsageExtra[] = []
  const root = creditsData !== null && typeof creditsData === 'object' ? (creditsData as Record<string, unknown>) : {}
  const credits = root.credits !== null && typeof root.credits === 'object' ? (root.credits as Record<string, unknown>) : {}
  const limits = root.windowLimits !== null && typeof root.windowLimits === 'object' ? (root.windowLimits as Record<string, unknown>) : {}
  const fiveHour = limits.fiveHour !== null && typeof limits.fiveHour === 'object' ? (limits.fiveHour as Record<string, unknown>) : {}
  const weekly = limits.weekly !== null && typeof limits.weekly === 'object' ? (limits.weekly as Record<string, unknown>) : {}

  const fivePercent = commandCodePercent(fiveHour.used, fiveHour.cap)
  if (fivePercent !== undefined) {
    const w = percentWindow(
      'five-hour',
      '5 小时',
      {
        percent: fivePercent,
        resetsAt: commandCodeResetIso(fiveHour.resetAt)
      },
      undefined,
      fiveHour.exceeded === true ? 'exceeded' : 'ok'
    )
    if (w) windows.push(w)
  }

  const weeklyPercent = commandCodePercent(weekly.used, weekly.cap)
  if (weeklyPercent !== undefined) {
    const w = percentWindow(
      'weekly',
      '本周',
      {
        percent: weeklyPercent,
        resetsAt: commandCodeResetIso(weekly.resetAt)
      },
      7,
      weekly.exceeded === true ? 'exceeded' : 'ok'
    )
    if (w) windows.push(w)
  }

  const summary = summaryData !== null && typeof summaryData === 'object' ? (summaryData as Record<string, unknown>) : undefined
  const subRoot = subscriptionData !== null && typeof subscriptionData === 'object' ? (subscriptionData as Record<string, unknown>) : undefined
  const subscription =
    subRoot && subRoot.data !== null && typeof subRoot.data === 'object'
      ? (subRoot.data as Record<string, unknown>)
      : subRoot

  const remaining = finite(credits.monthlyCredits)
  const usedMonthly = finite(summary?.totalMonthlyCredits) ?? finite(summary?.totalCost)
  const monthlyCap = remaining !== undefined && usedMonthly !== undefined ? remaining + usedMonthly : undefined
  const monthlyPercent = commandCodePercent(usedMonthly, monthlyCap)

  let periodDays: number | undefined
  if (subscription) {
    const start = typeof subscription.currentPeriodStart === 'string' ? Date.parse(subscription.currentPeriodStart) : NaN
    const end = typeof subscription.currentPeriodEnd === 'string' ? Date.parse(subscription.currentPeriodEnd) : NaN
    if (Number.isFinite(start) && Number.isFinite(end) && end > start) {
      periodDays = Math.max(1, Math.round((end - start) / 86_400_000))
    }
  }

  if (monthlyPercent !== undefined) {
    const resets = typeof subscription?.currentPeriodEnd === 'string' ? subscription.currentPeriodEnd : undefined
    const w = percentWindow('monthly', '本月', { percent: monthlyPercent, resetsAt: resets }, periodDays, 'ok')
    if (w) windows.push(w)
  }

  if (remaining !== undefined) extras.push({ label: '剩余额度', value: `$${remaining.toFixed(2)}` })
  const plan = commandCodePlanLabel(subscription?.planId)
  if (plan.length > 0) extras.push({ label: '套餐', value: plan })

  return {
    windows,
    extras,
    ...(monthlyPercent === undefined
      ? { note: '本月上限需要“剩余月度额度 + 本期已用”才能推算；当前缺少用量汇总，暂不显示本月百分比。' }
      : {})
  }
}

export function openCodeUsageUrl(baseUrl: string): string {
  const clean = baseUrl.trim().replace(/\/+$/, '')
  if (/\/v1\/usage$/i.test(clean)) return clean
  if (/\/v1$/i.test(clean)) return `${clean}/usage`
  return `${clean}/v1/usage`
}

export function commandCodeOrigin(baseUrl: string): string {
  const url = new URL(baseUrl.trim())
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL must be http(s)')
  return url.origin
}

export function normalizeBaseUrl(value: unknown, fallback: string): string {
  if (typeof value !== 'string' || value.trim() === '') return fallback
  const trimmed = value.trim().replace(/\/+$/, '')
  try {
    const url = new URL(trimmed)
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return fallback
    return trimmed
  } catch {
    return fallback
  }
}

export function validateBaseUrl(value: string): string {
  const trimmed = value.trim().replace(/\/+$/, '')
  if (!trimmed) return ''
  let url: URL
  try {
    url = new URL(trimmed)
  } catch {
    throw new Error('Base URL 不是合法地址')
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Base URL 必须是 http 或 https 地址')
  return trimmed
}

export function normalizeRefreshSeconds(value: unknown): number {
  const n = finite(value)
  if (n === undefined) return 60
  return Math.max(15, Math.min(3600, Math.round(n)))
}

export function sanitizeGoals(value: unknown): GoalMap {
  const result: GoalMap = {}
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return result
  for (const [key, raw] of Object.entries(value as Record<string, unknown>).slice(0, 32)) {
    if (!/^(opencode|commandcode)\.[a-z][a-z0-9-]{0,31}$/.test(key)) continue
    const n = finite(raw)
    if (n === undefined || n < 0 || n > 100) continue
    result[key] = Math.round(n * 100) / 100
  }
  return result
}

export function errorText(error: unknown): string {
  if (error && typeof error === 'object' && 'message' in error) return String((error as { message?: unknown }).message ?? error)
  return String(error)
}

export function missingKeyResult(provider: ProviderId, label: string): ProviderUsage {
  return {
    provider,
    providerLabel: PROVIDER_LABELS[provider],
    status: 'missing_key',
    message: `未配置 ${label} API Key。请在「设置」页填写后刷新。`,
    fetchedAt: Date.now(),
    windows: [],
    extras: []
  }
}

export function errorResult(provider: ProviderId, label: string, message: string, source?: string, extras: UsageExtra[] = [], note?: string): ProviderUsage {
  return {
    provider,
    providerLabel: PROVIDER_LABELS[provider],
    status: 'error',
    message,
    fetchedAt: Date.now(),
    ...(source ? { source } : {}),
    windows: [],
    extras,
    ...(note ? { note } : {})
  }
}

export function okResult(
  provider: ProviderId,
  label: string,
  windows: UsageWindow[],
  extras: UsageExtra[],
  source: string,
  note?: string
): ProviderUsage {
  return {
    provider,
    providerLabel: PROVIDER_LABELS[provider],
    status: 'ok',
    fetchedAt: Date.now(),
    // `label` is kept in the signature so callers stay symmetric; the canonical label lives in the map.
    ...(label === PROVIDER_LABELS[provider] ? {} : {}),
    source,
    windows,
    extras,
    ...(note ? { note } : {})
  }
}

export function goalKey(provider: ProviderId, windowId: string): string {
  return `${provider}.${windowId}`
}

export function formatPercent(value: number): string {
  if (!Number.isFinite(value)) return '-'
  return `${Math.round(value * 10) / 10}%`
}
