// Shared panel <-> worker contract for Provider Usage.
export type ProviderId = 'opencode' | 'commandcode'

export type PlanKind = 'percent'

export type UsageWindow = {
  id: string
  label: string
  unit: PlanKind
  used: number
  limit: number
  percent: number
  resetsAt?: string
  periodDays?: number
  providerStatus?: 'ok' | 'exceeded'
}

export type UsageExtra = { label: string; value: string }

export type ProviderUsage = {
  provider: ProviderId
  providerLabel: string
  status: 'ok' | 'error' | 'missing_key'
  message?: string
  fetchedAt: number
  source?: string
  windows: UsageWindow[]
  extras: UsageExtra[]
  note?: string
}

export type SecretsProtection = 'os-keyring' | 'unavailable' | 'unknown'

export type GoalMap = Record<string, number>

export type ConfigState = {
  opencodeBaseUrl: string
  commandcodeBaseUrl: string
  refreshSeconds: number
  hasOpenCodeKey: boolean
  opencodeKeyHint: string
  hasCommandCodeKey: boolean
  commandcodeKeyHint: string
  secretsProtection: SecretsProtection
  goals: GoalMap
}

export const SECRET_NAMES: Record<ProviderId, string> = {
  opencode: 'opencode-go-api-key',
  commandcode: 'command-code-api-key'
}

export const DEFAULT_OPENCODE_BASE_URL = 'https://opencode.ai/zen/go'
export const DEFAULT_COMMANDCODE_BASE_URL = 'https://api.commandcode.ai'
export const DEFAULT_REFRESH_SECONDS = 60

export const PROVIDER_LABELS: Record<ProviderId, string> = {
  opencode: 'OpenCode Go',
  commandcode: 'Command Code'
}

declare module 'orca' {
  interface PluginRequests {
    /** Fetch official usage for both providers (worker makes all network calls). */
    'usage.get': { input: { force?: boolean }; output: { results: ProviderUsage[]; fetchedAt: number; goals: GoalMap } }
    /** Read local config, secret presence hints and local goals. */
    'config.get': { output: ConfigState }
    /** Save BaseURL and refresh interval settings. */
    'config.save': {
      input: { opencodeBaseUrl: string; commandcodeBaseUrl: string; refreshSeconds: number }
      output: ConfigState
    }
    /** Save an API key into the plugin's encrypted secrets (never returned to the panel). */
    'secret.save': { input: { provider: ProviderId; apiKey: string }; output: ConfigState }
    /** Delete a stored API key. */
    'secret.clear': { input: { provider: ProviderId }; output: ConfigState }
    /** Save local usage goals (threshold percent per window). Never sent to providers. */
    'goals.save': { input: { goals: GoalMap }; output: { goals: GoalMap } }
  }
}
