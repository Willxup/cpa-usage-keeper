// 仅为演示构造的身份；模型 ID 的官方来源与可用性限制见本目录 README。
export interface DemoIdentity {
  id: string
  type: string
  provider: string
  authType: 1 | 2
  models: readonly string[]
  plan?: string
  disabled?: boolean
  usedPercent: number
  resetMinutes: number
  trafficWeight?: number
  quotaErrorStatus?: 401 | 402
}

export const demoIdentities: readonly DemoIdentity[] = [
  { id: 'codex-pro20', type: 'codex', provider: 'codex', authType: 1, plan: 'pro-20x', models: ['gpt-6-astra', 'gpt-6.1-sol'], usedPercent: 32, resetMinutes: 145, trafficWeight: 7 },
  { id: 'claude-max20', type: 'claude', provider: 'claude', authType: 1, plan: 'max-20x', models: ['claude-fable-5-2', 'claude-sonnet-5-5'], usedPercent: 68, resetMinutes: 22, trafficWeight: 6 },
  { id: 'antigravity-ultra', type: 'antigravity', provider: 'antigravity', authType: 1, plan: 'ultra', models: ['gemini-4-carbon', 'gemini-4-argon'], usedPercent: 91, resetMinutes: 8, trafficWeight: 5 },
  { id: 'codex-plus', type: 'codex', provider: 'codex', authType: 1, plan: 'plus', models: ['gpt-6.1-sol'], usedPercent: 17, resetMinutes: 237, trafficWeight: 3 },
  { id: 'claude-pro', type: 'claude', provider: 'claude', authType: 1, plan: 'pro', models: ['claude-sonnet-5-5'], usedPercent: 49, resetMinutes: 95, trafficWeight: 4 },
  { id: 'antigravity-pro', type: 'antigravity', provider: 'antigravity', authType: 1, plan: 'pro', models: ['gemini-4-argon'], usedPercent: 73, resetMinutes: 63, trafficWeight: 4 },
  { id: 'antigravity-free', type: 'antigravity', provider: 'antigravity', authType: 1, plan: 'free', models: ['gemini-4-hydrogen'], usedPercent: 27, resetMinutes: 190, trafficWeight: 2 },
  { id: 'kimi-code', type: 'kimi-ai', provider: 'kimi-ai', authType: 1, models: ['kimi-k3.1-pro'], usedPercent: 54, resetMinutes: 105, trafficWeight: 3 },
  { id: 'codex-paused', type: 'codex', provider: 'codex', authType: 1, plan: 'pro-5x', models: ['gpt-6-astra'], disabled: true, usedPercent: 0, resetMinutes: 180 },
  { id: 'codex-expired', type: 'codex', provider: 'codex', authType: 1, plan: 'plus', models: ['gpt-6.1-sol'], usedPercent: 0, resetMinutes: 180, quotaErrorStatus: 401 },
  { id: 'openai-api', type: 'openai', provider: 'openai', authType: 2, models: ['gpt-6-astra', 'gpt-6.1-sol'], usedPercent: 0, resetMinutes: 180, trafficWeight: 6 },
  { id: 'anthropic-api', type: 'claude', provider: 'claude', authType: 2, models: ['claude-fable-5-2', 'claude-sonnet-5-5'], usedPercent: 0, resetMinutes: 180, trafficWeight: 5 },
  { id: 'google-api', type: 'gemini', provider: 'gemini', authType: 2, models: ['gemini-4-carbon', 'gemini-4-hydrogen'], usedPercent: 0, resetMinutes: 180, trafficWeight: 4 },
  // CPA 的 OpenAI-compatible 供应商仍使用受支持的 openai type，名称区分具体上游。
  { id: 'deepseek-api', type: 'openai', provider: 'openai', authType: 2, models: ['deepseek-v4.1-flash', 'deepseek-v4-pro'], usedPercent: 0, resetMinutes: 180, trafficWeight: 4 },
  { id: 'xai-api', type: 'xai', provider: 'xai', authType: 2, models: ['grok-4.7'], usedPercent: 0, resetMinutes: 180, trafficWeight: 3 },
  { id: 'qwen-api', type: 'openai', provider: 'openai', authType: 2, models: ['qwen4-max-preview'], usedPercent: 0, resetMinutes: 180, trafficWeight: 4 },
  { id: 'kimi-api', type: 'openai', provider: 'openai', authType: 2, models: ['kimi-k3.1-pro'], usedPercent: 0, resetMinutes: 180, trafficWeight: 3 },
  { id: 'claude-paused', type: 'claude', provider: 'claude', authType: 2, models: ['claude-sonnet-5-5'], disabled: true, usedPercent: 0, resetMinutes: 180 },
  { id: 'xai-paused', type: 'xai', provider: 'xai', authType: 2, models: ['grok-4.7'], disabled: true, usedPercent: 0, resetMinutes: 180 },
]

export const demoIdentityById = new Map(demoIdentities.map(identity => [identity.id, identity]))
