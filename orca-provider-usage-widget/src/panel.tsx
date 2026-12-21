// Orca components panel for official provider usage. All network calls and secrets live in src/worker.ts.
import {
  atom,
  Badge,
  Box,
  Button,
  Callout,
  Card,
  Collapsible,
  Heading,
  IconButton,
  Input,
  KeyValue,
  plugin,
  Progress,
  read,
  RelativeTime,
  Row,
  Separator,
  set,
  Spinner,
  Stack,
  Tab,
  Tabs,
  Text,
  update,
  type PanelContext
} from 'orca'
import {
  DEFAULT_COMMANDCODE_BASE_URL,
  DEFAULT_OPENCODE_BASE_URL,
  DEFAULT_REFRESH_SECONDS,
  PROVIDER_LABELS,
  type ConfigState,
  type GoalMap,
  type ProviderId,
  type ProviderUsage,
  type UsageWindow
} from './protocol'
import { WINDOW_DEFS, errorText, formatPercent, goalKey } from './usage'

const config = atom<ConfigState | null>(null)
const usage = atom<ProviderUsage[]>([])
const loading = atom<boolean>(false)
const error = atom<string | null>(null)
const notice = atom<string | null>(null)
const tab = atom<string>('opencode')
const keyDraftOpenCode = atom<string>('')
const keyDraftCommandCode = atom<string>('')
const baseDraftOpenCode = atom<string>(DEFAULT_OPENCODE_BASE_URL)
const baseDraftCommandCode = atom<string>(DEFAULT_COMMANDCODE_BASE_URL)
const refreshDraft = atom<string>(String(DEFAULT_REFRESH_SECONDS))
const goalDrafts = atom<Record<string, string>>({})

function goalsToDrafts(goals: GoalMap): Record<string, string> {
  const drafts: Record<string, string> = {}
  for (const provider of Object.keys(WINDOW_DEFS) as ProviderId[]) {
    for (const win of WINDOW_DEFS[provider]) {
      const key = goalKey(provider, win.id)
      const value = goals[key]
      drafts[key] = typeof value === 'number' ? String(value) : ''
    }
  }
  return drafts
}

function applyConfig(next: ConfigState): void {
  set(config, next)
  set(baseDraftOpenCode, next.opencodeBaseUrl)
  set(baseDraftCommandCode, next.commandcodeBaseUrl)
  set(refreshDraft, String(next.refreshSeconds))
  set(goalDrafts, goalsToDrafts(next.goals))
}

async function refresh(force = false): Promise<void> {
  set(loading, true)
  set(error, null)
  try {
    const cfg = await plugin.request('config.get')
    applyConfig(cfg)
    const response = await plugin.request('usage.get', { force })
    set(usage, response.results)
    if (response.goals) {
      const current = read(config)
      if (current) set(config, { ...current, goals: response.goals })
    }
  } catch (e) {
    set(error, errorText(e))
  } finally {
    set(loading, false)
  }
}

export function setup(_ctx: PanelContext): void {
  // The panel refreshes when it opens and when the user presses refresh (or saves settings/keys).
  void refresh(false)
}

async function saveSecret(provider: ProviderId): Promise<void> {
  const draft = provider === 'opencode' ? read(keyDraftOpenCode) : read(keyDraftCommandCode)
  if (!draft.trim()) {
    set(error, '请先输入 API Key')
    return
  }
  set(loading, true)
  set(error, null)
  set(notice, null)
  try {
    const next = await plugin.request('secret.save', { provider, apiKey: draft.trim() })
    applyConfig(next)
    if (provider === 'opencode') set(keyDraftOpenCode, '')
    else set(keyDraftCommandCode, '')
    set(notice, `${PROVIDER_LABELS[provider]} API Key 已加密保存`)
    void refresh(false)
  } catch (e) {
    set(error, errorText(e))
  } finally {
    set(loading, false)
  }
}

async function clearSecret(provider: ProviderId): Promise<void> {
  set(loading, true)
  set(error, null)
  set(notice, null)
  try {
    const next = await plugin.request('secret.clear', { provider })
    applyConfig(next)
    set(notice, `${PROVIDER_LABELS[provider]} API Key 已清除`)
    void refresh(false)
  } catch (e) {
    set(error, errorText(e))
  } finally {
    set(loading, false)
  }
}

async function saveConfig(): Promise<void> {
  const seconds = Number(read(refreshDraft))
  if (!Number.isFinite(seconds) || seconds < 15 || seconds > 3600) {
    set(error, '自动刷新间隔需要是 15–3600 之间的整数秒')
    return
  }
  set(loading, true)
  set(error, null)
  set(notice, null)
  try {
    const next = await plugin.request('config.save', {
      opencodeBaseUrl: read(baseDraftOpenCode),
      commandcodeBaseUrl: read(baseDraftCommandCode),
      refreshSeconds: Math.round(seconds)
    })
    applyConfig(next)
    set(notice, '配置已保存')
    void refresh(true)
  } catch (e) {
    set(error, errorText(e))
  } finally {
    set(loading, false)
  }
}

function updateGoalDraft(key: string, value: string): void {
  update(goalDrafts, (prev) => ({ ...prev, [key]: value }))
}

async function saveGoals(provider: ProviderId): Promise<void> {
  const current = read(config)
  const next: GoalMap = { ...(current?.goals ?? {}) }
  const drafts = read(goalDrafts)
  for (const win of WINDOW_DEFS[provider]) {
    const key = goalKey(provider, win.id)
    const raw = (drafts[key] ?? '').trim()
    if (!raw) {
      delete next[key]
      continue
    }
    const value = Number(raw.replace(/%$/, ''))
    if (!Number.isFinite(value) || value < 0 || value > 100) {
      set(error, `${win.label} 的目标需要是 0–100 的百分比`)
      return
    }
    next[key] = Math.round(value * 100) / 100
  }
  set(loading, true)
  set(error, null)
  set(notice, null)
  try {
    const saved = await plugin.request('goals.save', { goals: next })
    if (current) set(config, { ...current, goals: saved.goals })
    set(goalDrafts, goalsToDrafts(saved.goals))
    set(notice, `${PROVIDER_LABELS[provider]} 的本地目标已保存`)
  } catch (e) {
    set(error, errorText(e))
  } finally {
    set(loading, false)
  }
}

async function clearGoals(provider: ProviderId): Promise<void> {
  const current = read(config)
  if (!current) return
  const next: GoalMap = { ...current.goals }
  for (const win of WINDOW_DEFS[provider]) delete next[goalKey(provider, win.id)]
  set(loading, true)
  set(error, null)
  set(notice, null)
  try {
    const saved = await plugin.request('goals.save', { goals: next })
    set(config, { ...current, goals: saved.goals })
    set(goalDrafts, goalsToDrafts(saved.goals))
    set(notice, `${PROVIDER_LABELS[provider]} 的本地目标已清除`)
  } catch (e) {
    set(error, errorText(e))
  } finally {
    set(loading, false)
  }
}

function formatReset(iso?: string): string {
  if (!iso) return ''
  const ms = Date.parse(iso)
  if (!Number.isFinite(ms)) return iso
  try {
    return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch {
    return new Date(ms).toISOString()
  }
}

function segmentBar(percent: number, days: number): string {
  const total = Math.max(1, Math.min(60, Math.round(days)))
  const filled = Math.max(0, Math.min(total, Math.round((percent / 100) * total)))
  return '▰'.repeat(filled) + '▱'.repeat(total - filled)
}

function windowTone(win: UsageWindow, goal: number | null): 'neutral' | 'warning' | 'danger' | 'success' {
  if (win.providerStatus === 'exceeded') return 'danger'
  if (win.percent >= 100) return 'danger'
  if (goal !== null && win.percent >= goal) return 'warning'
  return 'neutral'
}

function UsageWindowCard({ win, goal }: { win: UsageWindow; goal: number | null }) {
  const reset = win.resetsAt ? formatReset(win.resetsAt) : ''
  const resetMs = win.resetsAt ? Date.parse(win.resetsAt) : NaN
  const tone = windowTone(win, goal)
  return (
    <Box direction="column" gap="xs" padding="sm" border radius="md" background="card">
      <Row justify="between" align="center">
        <Text weight="semibold">{win.label}</Text>
        <Text weight="semibold" size="md" tone={tone === 'neutral' ? undefined : tone}>
          {formatPercent(win.percent)}
        </Text>
      </Row>
      {win.providerStatus === 'exceeded' ? <Badge tone="danger">已超限</Badge> : null}
      <Progress label={`${win.label} 用量`} labelHidden value={Math.max(0, Math.min(100, win.percent))} />
      {win.periodDays ? (
        <Text muted size="xs">
          {segmentBar(win.percent, win.periodDays)} · {win.periodDays} 份
        </Text>
      ) : null}
      <Row justify="between" align="center" wrap gap="xs">
        {reset ? (
          <Row gap="xs" align="center">
            <Text muted size="xs">
              重置 {reset}
            </Text>
            {Number.isFinite(resetMs) ? <RelativeTime at={resetMs} muted /> : null}
          </Row>
        ) : (
          <Text muted size="xs">
            接口未提供重置时间
          </Text>
        )}
        <Text muted size="xs" tone={goal !== null && win.percent >= goal ? 'warning' : undefined}>
          {goal !== null ? `目标 ${goal}%${win.percent >= goal ? '（已达）' : ''}` : '未设目标'}
        </Text>
      </Row>
    </Box>
  )
}

function providerGoals(goals: GoalMap, provider: ProviderId): boolean {
  return WINDOW_DEFS[provider].some((win) => typeof goals[goalKey(provider, win.id)] === 'number')
}

function GoalsEditor({ provider, cfg }: { provider: ProviderId; cfg: ConfigState }) {
  const drafts = read(goalDrafts)
  return (
    <Collapsible
      title="目标设置（仅本地）"
      description="为每个窗口设用量阈值（%）；只保存到本机插件存储，绝不发送给服务端。"
    >
      <Stack gap="sm">
        {WINDOW_DEFS[provider].map((win) => {
          const key = goalKey(provider, win.id)
          return (
            <Input
              key={key}
              label={`${win.label} 目标（%）`}
              value={drafts[key] ?? ''}
              placeholder="例如 80；留空表示不设"
              onChange={(value) => updateGoalDraft(key, value)}
            />
          )
        })}
        <Row gap="xs" wrap>
          <Button icon="check" size="sm" onPress={() => void saveGoals(provider)} disabled={read(loading)}>
            保存目标
          </Button>
          <Button
            variant="ghost"
            size="sm"
            icon="delete"
            tone="danger"
            onPress={() => void clearGoals(provider)}
            disabled={read(loading) || !providerGoals(cfg.goals, provider)}
          >
            清除本家目标
          </Button>
        </Row>
      </Stack>
    </Collapsible>
  )
}

function UsageTab({ provider }: { provider: ProviderId }) {
  const results = read(usage)
  const cfg = read(config)
  const isLoading = read(loading)
  const result = results.find((item) => item.provider === provider)
  if (!result) {
    return <Spinner label="正在读取官方用量…" />
  }
  if (result.status === 'missing_key') {
    return (
      <Callout tone="warning" icon="warning" title="未配置 API Key">
        <Stack gap="sm">
          <Text>{result.message ?? '请在设置中填写 API Key。'}</Text>
          <Button icon="settings" onPress={() => set(tab, 'settings')}>
            去设置填写
          </Button>
        </Stack>
      </Callout>
    )
  }
  if (result.status === 'error') {
    return (
      <Stack gap="sm">
        <Callout tone="danger" icon="error" title="读取官方用量失败">
          <Stack gap="xs">
            <Text>{result.message ?? '请求失败'}</Text>
            {result.source ? (
              <Text muted size="xs">
                请求地址：{result.source}
              </Text>
            ) : null}
            <Button icon="refresh" size="sm" onPress={() => void refresh(true)} disabled={isLoading}>
              重试
            </Button>
          </Stack>
        </Callout>
        {result.note ? <Text muted size="xs">{result.note}</Text> : null}
        {result.extras.length > 0 ? <KeyValue items={result.extras} /> : null}
        {cfg ? <GoalsEditor provider={provider} cfg={cfg} /> : null}
      </Stack>
    )
  }

  return (
    <Stack gap="sm">
      <Row justify="between" align="center">
        <Text muted size="xs">
          数据更新于
        </Text>
        <RelativeTime at={result.fetchedAt} muted />
      </Row>
      {result.extras.length > 0 ? <KeyValue items={result.extras} /> : null}
      {result.windows.map((win) => {
        const goal = cfg?.goals?.[goalKey(provider, win.id)]
        return <UsageWindowCard key={win.id} win={win} goal={typeof goal === 'number' ? goal : null} />
      })}
      {result.note ? (
        <Callout tone="warning" icon="info">
          <Text size="sm">{result.note}</Text>
        </Callout>
      ) : null}
      {cfg ? <GoalsEditor provider={provider} cfg={cfg} /> : null}
      <Text muted size="xs">
        数据来源：官方用量接口（{result.source ?? PROVIDER_LABELS[provider]}）。
      </Text>
    </Stack>
  )
}

function SecretCard({ provider, cfg }: { provider: ProviderId; cfg: ConfigState }) {
  const hasKey = provider === 'opencode' ? cfg.hasOpenCodeKey : cfg.hasCommandCodeKey
  const hint = provider === 'opencode' ? cfg.opencodeKeyHint : cfg.commandcodeKeyHint
  const draft = provider === 'opencode' ? read(keyDraftOpenCode) : read(keyDraftCommandCode)
  const label = PROVIDER_LABELS[provider]
  const onChange = provider === 'opencode' ? setKeyO : setKeyC
  return (
    <Card
      title={`${label} API Key`}
      description="Key 只保存在本机加密密钥库；所有外网用量请求由后台 worker 发起，面板拿不到明文 Key。"
    >
      <Stack gap="sm">
        <Input
          label={`${label} API Key`}
          type="password"
          value={draft}
          placeholder={hasKey ? `已保存（${hint}）；输入新 Key 覆盖` : '粘贴 API Key'}
          onChange={onChange}
          disabled={cfg.secretsProtection === 'unavailable'}
        />
        <Row gap="xs" wrap align="center">
          <Button
            icon="check"
            size="sm"
            onPress={() => void saveSecret(provider)}
            disabled={read(loading) || cfg.secretsProtection === 'unavailable'}
          >
            保存 Key
          </Button>
          <Button
            variant="ghost"
            size="sm"
            tone="danger"
            icon="delete"
            onPress={() => void clearSecret(provider)}
            disabled={read(loading) || !hasKey}
          >
            清除 Key
          </Button>
          <Badge tone={hasKey ? 'success' : 'warning'}>{hasKey ? `已配置 ${hint}` : '未配置'}</Badge>
        </Row>
      </Stack>
    </Card>
  )
}

function setKeyO(value: string): void {
  set(keyDraftOpenCode, value)
}

function setKeyC(value: string): void {
  set(keyDraftCommandCode, value)
}

function SettingsTab() {
  const cfg = read(config)
  if (!cfg) return <Spinner label="正在读取设置…" />
  return (
    <Stack gap="md">
      {cfg.secretsProtection === 'unavailable' ? (
        <Callout tone="warning" icon="warning" title="系统密钥库不可用">
          <Text size="sm">
            当前环境无法加密保存 API Key（secrets.protection = unavailable）。请先启用系统凭据服务后再保存 Key。
          </Text>
        </Callout>
      ) : null}
      <Callout tone="neutral" icon="info" title="隐私与数据来源">
        <Text size="sm">
          只展示 OpenCode Go 与 Command Code 官方接口返回的用量；接口失败或缺少 Key 时直接说明原因，不伪造本地估算数据。目标仅保存在本机。
        </Text>
      </Callout>
      <SecretCard provider="opencode" cfg={cfg} />
      <SecretCard provider="commandcode" cfg={cfg} />
      <Separator />
      <Card title="接口配置" description="BaseURL 与刷新间隔也同步到 Orca 设置 > 插件 > Provider Usage。">
        <Stack gap="sm">
          <Input
            label="OpenCode Go Base URL"
            value={read(baseDraftOpenCode)}
            placeholder={DEFAULT_OPENCODE_BASE_URL}
            onChange={(value) => set(baseDraftOpenCode, value)}
          />
          <Input
            label="Command Code Base URL"
            value={read(baseDraftCommandCode)}
            placeholder={DEFAULT_COMMANDCODE_BASE_URL}
            onChange={(value) => set(baseDraftCommandCode, value)}
          />
          <Input
            label="自动刷新间隔（秒，15–3600）"
            value={read(refreshDraft)}
            placeholder={String(DEFAULT_REFRESH_SECONDS)}
            onChange={(value) => set(refreshDraft, value)}
          />
          <Row gap="xs" wrap>
            <Button icon="check" onPress={() => void saveConfig()} disabled={read(loading)}>
              保存配置
            </Button>
            <Button variant="ghost" icon="refresh" onPress={() => void refresh(true)} disabled={read(loading)}>
              立即刷新用量
            </Button>
          </Row>
        </Stack>
      </Card>
      <Text muted size="xs">
        面板可见时按间隔自动刷新；也可随时点右上角刷新按钮。秘钥与用量缓存仅在后台 worker 内处理。
      </Text>
    </Stack>
  )
}

export default function Panel() {
  const activeTab = read(tab)
  const cfg = read(config)
  const isLoading = read(loading)
  const err = read(error)
  const noticeText = read(notice)
  const results = read(usage)
  const lastFetched = results.reduce((max, item) => Math.max(max, item.fetchedAt), 0)
  return (
    <Box direction="column" gap="md" padding="md" scroll="y" grow>
      <Row justify="between" align="center">
        <Heading level={2}>Provider Usage</Heading>
        <IconButton
          icon="refresh"
          label="刷新官方用量"
          tooltip={isLoading ? '正在刷新…' : '刷新官方用量'}
          variant="outline"
          disabled={isLoading}
          onPress={() => void refresh(true)}
        />
      </Row>
      <Row justify="between" align="center" wrap gap="xs">
        <Text muted size="xs">
          官方用量接口 · 本地目标
        </Text>
        {lastFetched > 0 ? <RelativeTime at={lastFetched} muted /> : null}
      </Row>
      <Tabs label="Provider Usage 页面" value={activeTab} onChange={(value) => set(tab, value)}>
        <Tab value="opencode" label="OpenCode Go" />
        <Tab value="commandcode" label="Command Code" />
        <Tab value="settings" label="设置" />
      </Tabs>
      {err ? (
        <Callout tone="danger" icon="error" title="操作失败">
          <Text size="sm">{err}</Text>
        </Callout>
      ) : null}
      {noticeText ? (
        <Callout tone="success" icon="check" title="已保存">
          <Text size="sm">{noticeText}</Text>
        </Callout>
      ) : null}
      {activeTab === 'opencode' ? <UsageTab provider="opencode" /> : null}
      {activeTab === 'commandcode' ? <UsageTab provider="commandcode" /> : null}
      {activeTab === 'settings' ? <SettingsTab /> : null}
      {cfg && activeTab !== 'settings' ? (
        <Text muted size="xs">
          数据只来自官方用量接口；目标仅保存在本机。
        </Text>
      ) : null}
    </Box>
  )
}
