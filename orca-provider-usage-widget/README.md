# Provider Usage（Orca 插件）

在 Orca 右侧边栏查看 **OpenCode Go** 与 **Command Code** 官方接口的用量：

- OpenCode Go：滚动窗口 / 本周 / 本月的已用百分比与重置时间。
- Command Code：5 小时 / 本周 / 本月已用百分比与重置时间、剩余月度额度（美元）、套餐名。
- 本地目标：为任意窗口设置用量阈值百分比，仅保存在本机 `orca.storage`，**不会**发送给服务商。
- 所有外网请求和密钥读写都在插件 worker（`src/worker.ts`）内完成；面板拿不到明文 Key，只拿到“是否已配置 + 末四位提示”。

## 功能与数据来源

| Provider | 接口 | 数据 |
| --- | --- | --- |
| OpenCode Go | `GET {opencodeBaseUrl}/v1/usage`（`Authorization: Bearer <key>`） | `rolling` / `weekly` / `monthly` 的 `percent`、`resetsAt` |
| Command Code | `GET {origin}/alpha/billing/credits`<br>`GET {origin}/alpha/usage/summary`<br>`GET {origin}/alpha/billing/subscriptions` | `windowLimits.fiveHour` / `.weekly`（`used`、`cap`、`resetAt`、`exceeded`）；`credits.monthlyCredits`；`summary.totalMonthlyCredits`（或 `totalCost`）；`planId`、`currentPeriodStart/End` |

- **Command Code 本月百分比** = 本期已用 ÷（剩余月度额度 + 本期已用）；缺少用量汇总时明确提示，不会伪造估算。
- 接口失败或未配置 Key 时，卡片直接显示失败原因/缺少 Key，不会用本地数据回退。
- 请求超时 15 秒，短时缓存 30 秒；“立即刷新”按钮会强制绕过缓存。
- 面板在打开时、保存 Key/配置/目标后以及点击右上角刷新按钮时拉取数据；`refreshSeconds` 设置已保存且同步到 Orca 设置页，当前版本不会后台定时轮询（避免面板关闭后仍占用 worker）。

## 安装与打开

```powershell
orca plugin install . --json
# 按输出的 Fingerprint 批准（本机信任后）：
orca plugin install . --json --approve <ap1-...>
```

- 插件标识：`local.provider-usage-widget`，版本 `1.0.0`，执行模型 `trusted-worker`。
- 权限：`storage:own`（本地目标、缓存）、`secrets:own`（加密保存 API Key）、`settings:own`（Base URL 与刷新间隔）。
- 打开面板：Orca 右侧边栏的 **Provider Usage**，或命令：
  ```powershell
  orca plugin open local.provider-usage-widget --panel provider-usage-widget
  ```
- 修改源码后重装：重新运行 `orca plugin install ...`，若输出要求新的批准指纹，再带 `--approve` 重装；随后 `orca plugin logs local.provider-usage-widget` 应只看到 `Provider Usage worker ready`。

## 配置

面板有三个标签页：**OpenCode Go**、**Command Code**、**设置**。

- **API Key**：在「设置」页粘贴并保存，写入 Orca 加密密钥库：
  - OpenCode Go：`opencode-go-api-key`
  - Command Code：`command-code-api-key`
  - 面板只显示“已配置 …末四位”；如系统报告 `secrets.protection = unavailable`，面板会禁用保存并提示原因。
- **Base URL**：
  - OpenCode Go 默认 `https://opencode.ai/zen/go`（自动拼接 `/v1/usage`；也可直接填完整 `.../v1/usage`）。
  - Command Code 默认 `https://api.commandcode.ai`（只取 origin 后拼接 `/alpha/...`）。
  - Base URL 与刷新间隔同时注册为 Orca 设置页里的插件设置项，可在面板或 Orca 设置中修改。
- **自动刷新间隔（秒）**：15–3600，默认 60；面板内输入框会校验范围并保存。
- **本地目标**：展开各标签页底部的「目标设置（仅本地）」，为窗口填 0–100 的百分比（留空=不设），保存后以进度条下方的“目标 xx%”和警示色标记。目标不会进入任何网络请求。

## 开发与验证

Orca 在加载时直接转译 `src/panel.tsx` 与 `src/worker.ts`，无需构建步骤。

```powershell
npx --yes --package typescript tsc -p .
orca plugin validate . --json
orca plugin test . --json
orca plugin check . --json
```

- `src/usage.test.ts`：解析、URL 规范化、目标清理。
- `src/worker.test.ts`：模拟 `fetch`，验证 Key 只在 worker 内、未配置 Key 不发请求、Command Code 三接口汇总、本地目标/配置保存。
- `src/panel.test.tsx`：面板在缺少 Key 时显示引导并可切到设置页。
- `src/panel.check.ts`：检查时的渲染场景（无 Key，不会发起真实网络请求）。

截图检查（宽/窄、浅/深主题）：

```powershell
orca plugin shot local.provider-usage-widget --panel provider-usage-widget --width 760 --out .orca/shots/wide.png --json
orca plugin shot local.provider-usage-widget --panel provider-usage-widget --width 474 --out .orca/shots/narrow.png --json
```

> 「深色主题」如果 Orca 窗口处于可见状态，`--theme dark` 不会切主题（结果里 `themeApplied: false`）；可改用 `orca plugin shot . --scenario <name> --theme dark` 在替身宿主上查看主题渲染，或在设置中切换 Orca 主题后重拍。

## 文件结构

```
orca-plugin.json        清单、面板/设置贡献、能力声明
src/protocol.ts         面板 <-> worker 的请求类型、默认值、密钥名
src/usage.ts            纯函数：接口解析、URL 规范化、目标清理、错误/成功结果构造
src/worker.ts           worker：orca.secrets / settings / storage、fetch 官方接口
src/panel.tsx           Orca components 面板（Tabs、Card、Progress、Goal 编辑器）
src/*.test.ts(x)        单元测试
src/panel.check.ts      check 场景
```
