// @vitest-environment happy-dom
// 品牌对照表：把每个入口“输入 → Logo / 名称”固定成快照，作为品牌注册表重构前后的比对基线。
// 快照只记录用户可见的结果（图片文件、名称、筛选项与计数）；探针一段随实现调整，快照的改动必须是已确认的行为变化。
import { act, type ReactElement } from 'react'
import { createRoot } from 'react-dom/client'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest'
import i18n from '@/i18n'
import type { UsageIdentity } from '@/lib/types'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import { usePortalTooltip } from '@/components/ui/PortalTooltip'
import { SessionClientIcon } from '@/components/usage/SessionClientIcon'
import { CredentialProviderFilterBar } from '@/components/usage/credentials/CredentialProviderFilterBar'
import { credentialBrandOverride } from '@/components/usage/credentials/credentialBrand'
import { normalizeCredentialProviderFilterKey, type CredentialProviderFilterScope } from '@/components/usage/credentials/credentialProviderFilters'
import { buildAiProviderCredentialRows, buildCredentialRows } from '@/components/usage/credentials/credentialViewModels'
import { ModelCatalog } from '@/components/usage/models/ModelCatalog'
import { loadModelProviderFilter, MODEL_CATALOG_PREFERENCES_KEY, modelProvider, normalizeCatalog } from '@/components/usage/models/modelCatalogUtils'
import { RankingClientBadges, resolveRankingClients } from '@/components/usage/ranking/RankingClientBadges'

const LANGUAGES = ['en', 'zh', 'zh-TW'] as const

// ---- 探针：读取各入口当前的 Logo 与名称 ----

// 小图标在测试里会内联成 data URI，按资源表把 src 还原成文件名。
const ASSET_NAMES = new Map(Object.entries(import.meta.glob<string>('../../../assets/**/*.{svg,webp}', { eager: true, import: 'default' }))
  .map(([path, url]) => [url, path.split('/').pop() ?? path]))

function assetName(src: string | null | undefined): string {
  return src ? ASSET_NAMES.get(src) ?? `unknown(${src.slice(0, 24)})` : '-'
}

function logoOf(element: ReactElement): string {
  const src = /<img[^>]*src="([^"]+)"/.exec(renderToStaticMarkup(element))?.[1]
  return assetName(src?.replaceAll('&amp;', '&').replaceAll('&quot;', '"').replaceAll('&#x27;', "'"))
}

function identity(type: string, authType: 1 | 2): UsageIdentity {
  return { id: type, identity: `${type}-identity`, name: type, type, provider: type, auth_type: authType } as UsageIdentity
}

// 请求事件来源、会话来源、AI 供应商与订阅额度账号直接按原始 type 取 Logo。
const sourceLogo = (type: string) => logoOf(<ProviderBrandIcon providerType={type} size={20} />)
// 认证文件按凭证语境取 Logo，名称是详情抽屉图标的无障碍名称。
const credentialLogo = (type: string) => logoOf(<ProviderBrandIcon providerType={credentialBrandOverride(type)?.iconType ?? type} size={20} />)
const credentialName = (type: string) => credentialLogo(type) === '-' ? '-' : buildCredentialRows([identity(type, 1)])[0].typeLabel
const aiProviderName = (type: string) => sourceLogo(type) === '-' ? '-' : buildAiProviderCredentialRows([identity(type, 2)])[0].typeLabel
// 请求事件与会话构成只按模型 ID 识别，不带 owner。
const modelLogo = (model: string) => logoOf(<ProviderBrandIcon providerType={modelProvider(model).icon} size={20} />)
// Ranking 目录把 gpt-chat-latest 归一为 chat-latest，只在这里归到 OpenAI。
const rankingModelLogo = (model: string) => logoOf(<ProviderBrandIcon providerType={modelProvider(model, model === 'chat-latest' ? 'openai' : undefined).icon} size={20} />)

function ClientIcon({ id }: { id: string }) {
  return <SessionClientIcon client={{ id, name: `${id} name` }} fallbackLabel="Unknown client" tooltipActions={usePortalTooltip()} />
}

// ---- 输出整理 ----

function table(rows: ReadonlyArray<readonly [string, ...string[]]>): string {
  return `\n${rows.map(([input, ...values]) => `${JSON.stringify(input)} → ${values.join(' | ')}`).join('\n')}\n`
}

function filterPills(container: ParentNode): Array<[string, string, string]> {
  return [...container.querySelectorAll('[role="toolbar"] button')].map((button) => {
    const [first, ...rest] = [...button.children]
    const label = first.querySelector('img, svg') ? rest[0] : first
    return [label.textContent ?? '', button.lastElementChild?.textContent ?? '', assetName(button.querySelector('img')?.getAttribute('src'))]
  })
}

async function renderInto(element: ReactElement): Promise<HTMLElement> {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(element))
  const snapshot = container.cloneNode(true) as HTMLElement
  await act(async () => root.unmount())
  container.remove()
  return snapshot
}

// ---- 输入样本 ----

const SOURCE_TYPES = [
  'antigravity', 'cdpa', 'claude', 'cline', 'codebuddy', 'codex', 'cohere', 'deepseek', 'devin', 'doubao', 'doubaowork',
  'gemini', 'gemini-cli', 'gemini-interactions', 'githubcopilot', 'hunyuan', 'kimi', 'kimi-ai', 'kimi.ai', 'kimi.com',
  'meta', 'minimax', 'mistral', 'muse', 'opencode', 'opencode-zen-free', 'openai', 'pi', 'qoder', 'qwen', 'roocode',
  'stepfun', 'trae', 'vertex', 'workbuddy', 'xai', 'xiaomimimo', 'mimo', 'zai', 'zcode', 'z.ai', 'z-ai', 'zhipu', 'glm',
  'chatglm', ' KIMI.COM ', ' Z.AI ', 'anthropic', 'google', 'x-ai', 'claude-code', 't3-code', 'keeper', 'iflow',
  'constructor', '__proto__', '',
]

const CREDENTIAL_TYPES = [
  'antigravity', 'claude', 'codex', 'devin', 'doubaowork', 'gemini', 'gemini-cli', 'kimi', 'kimi.com', 'meta',
  'opencode-zen-free', 'qoder', 'trae', 'vertex', 'workbuddy', 'xai', 'zcode', 'iflow',
]

const AI_PROVIDER_TYPES = ['claude', 'codex', 'gemini', 'gemini-cli', 'gemini-interactions', 'meta', 'openai', 'vertex', 'xai', 'deepseek', 'iflow']

const FILTER_COUNTS: Record<CredentialProviderFilterScope, Array<{ type: string; count: number }>> = {
  credentials: [
    'antigravity', 'claude', 'codex', 'devin', 'doubaowork', 'gemini', 'gemini-cli', 'kimi', 'kimi.com', 'meta',
    'opencode-zen-free', 'qoder', 'trae', 'vertex', 'workbuddy', 'xai', 'iflow', 'gemini-interactions',
  ].map((type, index) => ({ type, count: index + 1 })),
  'ai-provider': [
    'claude', 'codex', 'gemini', 'gemini-cli', 'gemini-interactions', 'meta', 'openai', 'vertex', 'xai', 'deepseek', 'kimi',
  ].map((type, index) => ({ type, count: index + 1 })),
}

// 模型前缀样本覆盖每条规则，并用不匹配的 owner 证明前缀优先；后半段覆盖 owner 回退与易误判的名字。
const MODEL_SAMPLES: Array<[string, string | undefined]> = [
  ['gpt-6-astra', 'anthropic'], ['chatgpt-4o-latest', 'custom'], ['codex-mini-latest', 'custom'], ['o1', 'anthropic'],
  ['o3-mini', 'google'], ['team/o4-mini', 'custom'], ['claude-sonnet-4-6', 'openai'], ['gemini-3.1-pro-preview', 'vertex'],
  ['grok-4-fast', 'openai'], ['kimi-k2.5', 'openai'], ['moonshot-v1-32k', 'openai'], ['meta-llama/Llama-3.1-70B-Instruct', 'openai'],
  ['llama3.1', 'openai'], ['deepseek-chat', 'openai'], ['Qwen/Qwen3.5-Plus', 'openai'], ['muse-spark', 'meta'],
  ['mistralai/Mistral-Small', 'openai'], ['codestral-latest', 'openai'], ['mixtral-8x7b', 'openai'], ['MiniMax-M2.5', 'openai'],
  ['route/DOUBAO-seed-evolving', 'openai'], ['hunyuan-turbos', 'openai'], ['team/Hy4-Flash', 'openai'], ['mimo-v2.6-pro', 'openai'],
  ['step-3.7-flash', 'openai'], ['command-a-plus', 'openai'], ['z-ai/GLM-5', 'openai'], ['chatglm3-6b', 'openai'],
  ['hybrid-4', 'custom'], ['step-custom', 'custom'], ['mimosa', 'custom'], ['command-agent', 'custom'], ['chat-latest', 'custom'],
  ['gptish', 'anthropic'], ['o365', 'anthropic'], ['claudette', 'openai'], ['museum', 'meta'], ['my-gpt-6-astra', ' Team Gateway '],
  ...[
    'anthropic', 'google', 'google-ai', 'x-ai', 'x.ai', 'antigravity', 'cdpa', 'claude', 'cline', 'codebuddy', 'codex', 'cohere',
    'deepseek', 'devin', 'doubao', 'doubaowork', 'gemini', 'gemini-cli', 'gemini-interactions', 'githubcopilot', 'hunyuan', 'kimi',
    'kimi.com', 'meta', 'minimax', 'mistral', 'muse', 'opencode', 'opencode-zen-free', 'openai', 'pi', 'qoder', ' QODER ', 'qwen',
    'roocode', 'stepfun', 'trae', 'vertex', 'workbuddy', 'xai', 'xiaomimimo', 'mimo', 'zai', 'zcode', 'z.ai', 'glm', 'zhipu',
    't3-code', 'keeper', 'constructor',
  ].map((owner): [string, string] => [`by-${owner.trim()}`, owner]),
  ['by-nobody', undefined],
]

const MODEL_ONLY_SAMPLES = ['gpt-5', 'claude-opus-4', 'glm-4', 'chat-latest', 'hybrid-4', 'custom-model']
const RANKING_MODEL_SAMPLES = ['chat-latest', 'gpt-chat-latest', 'Chat-Latest', 'team/chat-latest', 'claude-opus-4', 'custom-model']

const SESSION_CLIENT_IDS = [
  'antigravity', 'cdpa', 'claude-code', 'codex', 'codex-cli', 'codebuddy', 'codegeex', 'gemini-cli', 'grok-build', 'qwen-code',
  'opencode', 'cline', 'roo-code', 'kimi-cli', 'pi', 'deepseek-harness', 'github-copilot-chat', 'workbuddy', 'zcode', 't3-code',
  'orca', 'cindy', 'zed', 'continue', 'claude', 'gemini', 'keeper', 'constructor',
]

describe('brand mapping baseline', () => {
  beforeAll(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = true })
  afterAll(async () => { localStorage.clear(); await i18n.changeLanguage('en') })

  it('maps source types to logos', () => {
    expect(table(SOURCE_TYPES.map((type) => [type, sourceLogo(type)]))).toMatchInlineSnapshot(`
      "
      "antigravity" → antigravity.svg
      "cdpa" → cdpa.svg
      "claude" → claude.svg
      "cline" → cline.svg
      "codebuddy" → codebuddy.svg
      "codex" → codex.svg
      "cohere" → cohere.svg
      "deepseek" → deepseek.svg
      "devin" → devin.svg
      "doubao" → doubao-color.svg
      "doubaowork" → doubao-color.svg
      "gemini" → gemini.svg
      "gemini-cli" → gemini.svg
      "gemini-interactions" → gemini.svg
      "githubcopilot" → githubcopilot.svg
      "hunyuan" → hunyuan.svg
      "kimi" → kimi.svg
      "kimi-ai" → kimi.svg
      "kimi.ai" → kimi.svg
      "kimi.com" → kimi.svg
      "meta" → meta.svg
      "minimax" → minimax.svg
      "mistral" → mistral.svg
      "muse" → muse.svg
      "opencode" → opencode.svg
      "opencode-zen-free" → opencode.svg
      "openai" → openai.svg
      "pi" → pi.svg
      "qoder" → qoder-color.svg
      "qwen" → qwen.svg
      "roocode" → roocode.svg
      "stepfun" → stepfun.svg
      "trae" → trae-color.svg
      "vertex" → vertex.svg
      "workbuddy" → workbuddy.svg
      "xai" → grok.svg
      "xiaomimimo" → xiaomimimo.svg
      "mimo" → xiaomimimo.svg
      "zai" → zai.svg
      "zcode" → zai.svg
      "z.ai" → zai.svg
      "z-ai" → zai.svg
      "zhipu" → zai.svg
      "glm" → zai.svg
      "chatglm" → zai.svg
      " KIMI.COM " → kimi.svg
      " Z.AI " → zai.svg
      "anthropic" → -
      "google" → -
      "x-ai" → -
      "claude-code" → -
      "t3-code" → -
      "keeper" → -
      "iflow" → -
      "constructor" → -
      "__proto__" → -
      "" → -
      "
    `)
  })

  it('maps credential types to logos and names', async () => {
    const rows: Array<[string, ...string[]]> = CREDENTIAL_TYPES.map((type) => [type, credentialLogo(type)])
    for (const language of LANGUAGES) {
      await i18n.changeLanguage(language)
      rows.forEach((row) => row.push(credentialName(row[0])))
    }
    expect(table(rows)).toMatchInlineSnapshot(`
      "
      "antigravity" → antigravity.svg | antigravity | antigravity | antigravity
      "claude" → claude.svg | claude | claude | claude
      "codex" → codex.svg | codex | codex | codex
      "devin" → devin.svg | devin | devin | devin
      "doubaowork" → doubao-color.svg | Doubao Work | Doubao Work | Doubao Work
      "gemini" → gemini.svg | gemini | gemini | gemini
      "gemini-cli" → gemini.svg | gemini-cli | gemini-cli | gemini-cli
      "kimi" → kimi.svg | kimi | kimi | kimi
      "kimi.com" → kimi.svg | kimi.com | kimi.com | kimi.com
      "meta" → muse.svg | Muse | Muse | Muse
      "opencode-zen-free" → opencode.svg | OpenCode Zen Free | OpenCode Zen Free | OpenCode Zen Free
      "qoder" → qoder-color.svg | Qoder | Qoder | Qoder
      "trae" → trae-color.svg | Trae | Trae | Trae
      "vertex" → vertex.svg | vertex | vertex | vertex
      "workbuddy" → workbuddy.svg | WorkBuddy | WorkBuddy | WorkBuddy
      "xai" → grok.svg | xai | xai | xai
      "zcode" → zai.svg | ZCode | ZCode | ZCode
      "iflow" → - | - | - | -
      "
    `)
  })

  it('maps AI provider types to logos and names', async () => {
    const rows: Array<[string, ...string[]]> = AI_PROVIDER_TYPES.map((type) => [type, sourceLogo(type)])
    for (const language of LANGUAGES) {
      await i18n.changeLanguage(language)
      rows.forEach((row) => row.push(aiProviderName(row[0])))
    }
    expect(table(rows)).toMatchInlineSnapshot(`
      "
      "claude" → claude.svg | claude | claude | claude
      "codex" → codex.svg | codex | codex | codex
      "gemini" → gemini.svg | gemini | gemini | gemini
      "gemini-cli" → gemini.svg | gemini-cli | gemini-cli | gemini-cli
      "gemini-interactions" → gemini.svg | gemini-interactions | gemini-interactions | gemini-interactions
      "meta" → meta.svg | meta | meta | meta
      "openai" → openai.svg | openai | openai | openai
      "vertex" → vertex.svg | vertex | vertex | vertex
      "xai" → grok.svg | xai | xai | xai
      "deepseek" → deepseek.svg | deepseek | deepseek | deepseek
      "iflow" → - | - | - | -
      "
    `)
  })

  it('builds credential provider filter pills', async () => {
    const rows: Array<[string, ...string[]]> = []
    for (const scope of ['credentials', 'ai-provider'] as const) {
      for (const language of LANGUAGES) {
        await i18n.changeLanguage(language)
        // 链接指定、暂无凭证的筛选仍保留选中按钮。
        const selected = scope === 'credentials' ? 'zcode' : 'all'
        const container = await renderInto(<CredentialProviderFilterBar scope={scope} typeCounts={FILTER_COUNTS[scope]} value={selected} onChange={() => undefined} />)
        filterPills(container).forEach(([label, count, logo]) => rows.push([`${scope} ${language}`, label, count, logo]))
      }
    }
    expect(table(rows)).toMatchInlineSnapshot(`
      "
      "credentials en" → All | 171 | -
      "credentials en" → Antigravity | 1 | antigravity.svg
      "credentials en" → Claude | 2 | claude.svg
      "credentials en" → Codex | 3 | codex.svg
      "credentials en" → Doubao Work | 5 | doubao-color.svg
      "credentials en" → OpenCode Zen Free | 11 | opencode.svg
      "credentials en" → Qoder | 12 | qoder-color.svg
      "credentials en" → Trae | 13 | trae-color.svg
      "credentials en" → WorkBuddy | 15 | workbuddy.svg
      "credentials en" → ZCode | 0 | zai.svg
      "credentials en" → Devin | 4 | devin.svg
      "credentials en" → Gemini | 13 | gemini.svg
      "credentials en" → Kimi | 17 | kimi.svg
      "credentials en" → Muse | 10 | muse.svg
      "credentials en" → xAI | 16 | grok.svg
      "credentials en" → Vertex AI | 14 | vertex.svg
      "credentials zh" → 全部 | 171 | -
      "credentials zh" → Antigravity | 1 | antigravity.svg
      "credentials zh" → Claude | 2 | claude.svg
      "credentials zh" → Codex | 3 | codex.svg
      "credentials zh" → 豆包工作 | 5 | doubao-color.svg
      "credentials zh" → OpenCode Zen Free | 11 | opencode.svg
      "credentials zh" → Qoder | 12 | qoder-color.svg
      "credentials zh" → Trae | 13 | trae-color.svg
      "credentials zh" → WorkBuddy | 15 | workbuddy.svg
      "credentials zh" → ZCode | 0 | zai.svg
      "credentials zh" → Devin | 4 | devin.svg
      "credentials zh" → Gemini | 13 | gemini.svg
      "credentials zh" → Kimi | 17 | kimi.svg
      "credentials zh" → Muse | 10 | muse.svg
      "credentials zh" → xAI | 16 | grok.svg
      "credentials zh" → Vertex AI | 14 | vertex.svg
      "credentials zh-TW" → 全部 | 171 | -
      "credentials zh-TW" → Antigravity | 1 | antigravity.svg
      "credentials zh-TW" → Claude | 2 | claude.svg
      "credentials zh-TW" → Codex | 3 | codex.svg
      "credentials zh-TW" → 豆包工作 | 5 | doubao-color.svg
      "credentials zh-TW" → OpenCode Zen Free | 11 | opencode.svg
      "credentials zh-TW" → Qoder | 12 | qoder-color.svg
      "credentials zh-TW" → Trae | 13 | trae-color.svg
      "credentials zh-TW" → WorkBuddy | 15 | workbuddy.svg
      "credentials zh-TW" → ZCode | 0 | zai.svg
      "credentials zh-TW" → Devin | 4 | devin.svg
      "credentials zh-TW" → Gemini | 13 | gemini.svg
      "credentials zh-TW" → Kimi | 17 | kimi.svg
      "credentials zh-TW" → Muse | 10 | muse.svg
      "credentials zh-TW" → xAI | 16 | grok.svg
      "credentials zh-TW" → Vertex AI | 14 | vertex.svg
      "ai-provider en" → All | 66 | -
      "ai-provider en" → Codex | 2 | codex.svg
      "ai-provider en" → xAI | 9 | grok.svg
      "ai-provider en" → Gemini | 12 | gemini.svg
      "ai-provider en" → Claude | 1 | claude.svg
      "ai-provider en" → Vertex AI | 8 | vertex.svg
      "ai-provider en" → Meta | 6 | meta.svg
      "ai-provider en" → OpenAI | 7 | openai.svg
      "ai-provider zh" → 全部 | 66 | -
      "ai-provider zh" → Codex | 2 | codex.svg
      "ai-provider zh" → xAI | 9 | grok.svg
      "ai-provider zh" → Gemini | 12 | gemini.svg
      "ai-provider zh" → Claude | 1 | claude.svg
      "ai-provider zh" → Vertex AI | 8 | vertex.svg
      "ai-provider zh" → Meta | 6 | meta.svg
      "ai-provider zh" → OpenAI | 7 | openai.svg
      "ai-provider zh-TW" → 全部 | 66 | -
      "ai-provider zh-TW" → Codex | 2 | codex.svg
      "ai-provider zh-TW" → xAI | 9 | grok.svg
      "ai-provider zh-TW" → Gemini | 12 | gemini.svg
      "ai-provider zh-TW" → Claude | 1 | claude.svg
      "ai-provider zh-TW" → Vertex AI | 8 | vertex.svg
      "ai-provider zh-TW" → Meta | 6 | meta.svg
      "ai-provider zh-TW" → OpenAI | 7 | openai.svg
      "
    `)
  })

  it('keeps saved credential filter values', () => {
    const values = ['meta', 'muse', 'zcode', 'zai', 'doubaowork', 'doubao', 'opencode-zen-free', 'gemini', 'kimi', 'antigravity', 'openai', 'cline']
    expect(table(values.map((value) => [value, normalizeCredentialProviderFilterKey('credentials', value), normalizeCredentialProviderFilterKey('ai-provider', value)]))).toMatchInlineSnapshot(`
      "
      "meta" → meta | meta
      "muse" → all | all
      "zcode" → zcode | all
      "zai" → all | all
      "doubaowork" → doubaowork | all
      "doubao" → all | all
      "opencode-zen-free" → opencode-zen-free | all
      "gemini" → gemini | gemini
      "kimi" → kimi | all
      "antigravity" → antigravity | all
      "openai" → all | openai
      "cline" → all | all
      "
    `)
  })

  it('groups the model catalog by brand', async () => {
    // 模型与筛选按钮按运行环境的默认语言排序；快照固定用英文排序规则，避免随机器的系统语言变化。
    const collator = new Intl.Collator('en')
    const localeCompare = vi.spyOn(String.prototype, 'localeCompare').mockImplementation(function (this: string, that: string, locales?: string | string[], options?: Intl.CollatorOptions) {
      return locales === undefined && options === undefined ? collator.compare(this, that) : new Intl.Collator(locales, options).compare(this, that)
    })
    onTestFinished(() => localeCompare.mockRestore())
    const models = normalizeCatalog(MODEL_SAMPLES.map(([id, owner]) => ({ id, owned_by: owner })))
    const catalog = { models, loading: false, loaded: true, error: false, refresh: async () => undefined }
    const cards: Array<[string, ...string[]]> = models.map((model) => [model.id, model.provider.key])
    const pills: Array<[string, ...string[]]> = []
    for (const language of LANGUAGES) {
      await i18n.changeLanguage(language)
      localStorage.clear()
      const container = await renderInto(<ModelCatalog catalog={catalog} />)
      const rendered = new Map([...container.querySelectorAll('article')].map((card) => [
        card.querySelector('h3')?.textContent ?? '',
        [card.firstElementChild?.children[1]?.textContent ?? '', assetName(card.querySelector('img')?.getAttribute('src'))],
      ]))
      cards.forEach((row) => row.push(...(rendered.get(row[0]) ?? ['missing', '-'])))
      filterPills(container).forEach(([label, count, logo]) => pills.push([`pill ${language}`, label, count, logo]))
    }
    expect(table(cards)).toMatchInlineSnapshot(`
      "
      "by-anthropic" → provider:claude | Claude | claude.svg | Claude | claude.svg | Claude | claude.svg
      "by-antigravity" → provider:antigravity | Antigravity | antigravity.svg | Antigravity | antigravity.svg | Antigravity | antigravity.svg
      "by-cdpa" → provider:cdpa | cdpa | cdpa.svg | cdpa | cdpa.svg | cdpa | cdpa.svg
      "by-claude" → provider:claude | Claude | claude.svg | Claude | claude.svg | Claude | claude.svg
      "by-cline" → provider:cline | cline | cline.svg | cline | cline.svg | cline | cline.svg
      "by-codebuddy" → provider:codebuddy | codebuddy | codebuddy.svg | codebuddy | codebuddy.svg | codebuddy | codebuddy.svg
      "by-codex" → provider:codex | Codex | codex.svg | Codex | codex.svg | Codex | codex.svg
      "by-cohere" → provider:cohere | Cohere | cohere.svg | Cohere | cohere.svg | Cohere | cohere.svg
      "by-constructor" → owner:constructor | constructor | - | constructor | - | constructor | -
      "by-deepseek" → provider:deepseek | DeepSeek | deepseek.svg | DeepSeek | deepseek.svg | DeepSeek | deepseek.svg
      "by-devin" → provider:devin | Devin | devin.svg | Devin | devin.svg | Devin | devin.svg
      "by-doubao" → provider:doubao | Doubao | doubao-color.svg | Doubao | doubao-color.svg | Doubao | doubao-color.svg
      "by-doubaowork" → provider:doubaowork | doubaowork | doubao-color.svg | doubaowork | doubao-color.svg | doubaowork | doubao-color.svg
      "by-gemini" → provider:gemini | Gemini | gemini.svg | Gemini | gemini.svg | Gemini | gemini.svg
      "by-gemini-cli" → provider:gemini | Gemini | gemini.svg | Gemini | gemini.svg | Gemini | gemini.svg
      "by-gemini-interactions" → provider:gemini | Gemini | gemini.svg | Gemini | gemini.svg | Gemini | gemini.svg
      "by-githubcopilot" → provider:githubcopilot | githubcopilot | githubcopilot.svg | githubcopilot | githubcopilot.svg | githubcopilot | githubcopilot.svg
      "by-glm" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "by-google" → provider:gemini | Gemini | gemini.svg | Gemini | gemini.svg | Gemini | gemini.svg
      "by-google-ai" → provider:gemini | Gemini | gemini.svg | Gemini | gemini.svg | Gemini | gemini.svg
      "by-hunyuan" → provider:hunyuan | Hunyuan | hunyuan.svg | Hunyuan | hunyuan.svg | Hunyuan | hunyuan.svg
      "by-keeper" → owner:keeper | keeper | - | keeper | - | keeper | -
      "by-kimi" → provider:kimi | Kimi | kimi.svg | Kimi | kimi.svg | Kimi | kimi.svg
      "by-kimi.com" → provider:kimi | Kimi | kimi.svg | Kimi | kimi.svg | Kimi | kimi.svg
      "by-meta" → provider:meta | Meta | meta.svg | Meta | meta.svg | Meta | meta.svg
      "by-mimo" → provider:xiaomimimo | Xiaomi MiMo | xiaomimimo.svg | Xiaomi MiMo | xiaomimimo.svg | Xiaomi MiMo | xiaomimimo.svg
      "by-minimax" → provider:minimax | MiniMax | minimax.svg | MiniMax | minimax.svg | MiniMax | minimax.svg
      "by-mistral" → provider:mistral | Mistral | mistral.svg | Mistral | mistral.svg | Mistral | mistral.svg
      "by-muse" → provider:muse | Muse | muse.svg | Muse | muse.svg | Muse | muse.svg
      "by-nobody" → unknown |  | - |  | - |  | -
      "by-openai" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "by-opencode" → provider:opencode | opencode | opencode.svg | opencode | opencode.svg | opencode | opencode.svg
      "by-opencode-zen-free" → provider:opencode-zen-free | opencode-zen-free | opencode.svg | opencode-zen-free | opencode.svg | opencode-zen-free | opencode.svg
      "by-pi" → provider:pi | pi | pi.svg | pi | pi.svg | pi | pi.svg
      "by-qoder" → provider:qoder | qoder | qoder-color.svg | qoder | qoder-color.svg | qoder | qoder-color.svg
      "by-QODER" → provider:qoder | QODER | qoder-color.svg | QODER | qoder-color.svg | QODER | qoder-color.svg
      "by-qwen" → provider:qwen | Qwen | qwen.svg | Qwen | qwen.svg | Qwen | qwen.svg
      "by-roocode" → provider:roocode | roocode | roocode.svg | roocode | roocode.svg | roocode | roocode.svg
      "by-stepfun" → provider:stepfun | StepFun | stepfun.svg | StepFun | stepfun.svg | StepFun | stepfun.svg
      "by-t3-code" → owner:t3-code | t3-code | - | t3-code | - | t3-code | -
      "by-trae" → provider:trae | trae | trae-color.svg | trae | trae-color.svg | trae | trae-color.svg
      "by-vertex" → provider:vertex | Vertex | vertex.svg | Vertex | vertex.svg | Vertex | vertex.svg
      "by-workbuddy" → provider:workbuddy | workbuddy | workbuddy.svg | workbuddy | workbuddy.svg | workbuddy | workbuddy.svg
      "by-x-ai" → provider:xai | xAI | grok.svg | xAI | grok.svg | xAI | grok.svg
      "by-x.ai" → provider:xai | xAI | grok.svg | xAI | grok.svg | xAI | grok.svg
      "by-xai" → provider:xai | xAI | grok.svg | xAI | grok.svg | xAI | grok.svg
      "by-xiaomimimo" → provider:xiaomimimo | Xiaomi MiMo | xiaomimimo.svg | Xiaomi MiMo | xiaomimimo.svg | Xiaomi MiMo | xiaomimimo.svg
      "by-z.ai" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "by-zai" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "by-zcode" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "by-zhipu" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "chat-latest" → owner:custom | custom | - | custom | - | custom | -
      "chatglm3-6b" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "chatgpt-4o-latest" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "claude-sonnet-4-6" → provider:claude | Claude | claude.svg | Claude | claude.svg | Claude | claude.svg
      "claudette" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "codestral-latest" → provider:mistral | Mistral | mistral.svg | Mistral | mistral.svg | Mistral | mistral.svg
      "codex-mini-latest" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "command-a-plus" → provider:cohere | Cohere | cohere.svg | Cohere | cohere.svg | Cohere | cohere.svg
      "command-agent" → owner:custom | custom | - | custom | - | custom | -
      "deepseek-chat" → provider:deepseek | DeepSeek | deepseek.svg | DeepSeek | deepseek.svg | DeepSeek | deepseek.svg
      "gemini-3.1-pro-preview" → provider:gemini | Gemini | gemini.svg | Gemini | gemini.svg | Gemini | gemini.svg
      "gpt-6-astra" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "gptish" → provider:claude | Claude | claude.svg | Claude | claude.svg | Claude | claude.svg
      "grok-4-fast" → provider:xai | xAI | grok.svg | xAI | grok.svg | xAI | grok.svg
      "hunyuan-turbos" → provider:hunyuan | Hunyuan | hunyuan.svg | Hunyuan | hunyuan.svg | Hunyuan | hunyuan.svg
      "hybrid-4" → owner:custom | custom | - | custom | - | custom | -
      "kimi-k2.5" → provider:kimi | Kimi | kimi.svg | Kimi | kimi.svg | Kimi | kimi.svg
      "llama3.1" → provider:meta | Meta | meta.svg | Meta | meta.svg | Meta | meta.svg
      "meta-llama/Llama-3.1-70B-Instruct" → provider:meta | Meta | meta.svg | Meta | meta.svg | Meta | meta.svg
      "mimo-v2.6-pro" → provider:xiaomimimo | Xiaomi MiMo | xiaomimimo.svg | Xiaomi MiMo | xiaomimimo.svg | Xiaomi MiMo | xiaomimimo.svg
      "mimosa" → owner:custom | custom | - | custom | - | custom | -
      "MiniMax-M2.5" → provider:minimax | MiniMax | minimax.svg | MiniMax | minimax.svg | MiniMax | minimax.svg
      "mistralai/Mistral-Small" → provider:mistral | Mistral | mistral.svg | Mistral | mistral.svg | Mistral | mistral.svg
      "mixtral-8x7b" → provider:mistral | Mistral | mistral.svg | Mistral | mistral.svg | Mistral | mistral.svg
      "moonshot-v1-32k" → provider:kimi | Kimi | kimi.svg | Kimi | kimi.svg | Kimi | kimi.svg
      "muse-spark" → provider:muse | Muse | muse.svg | Muse | muse.svg | Muse | muse.svg
      "museum" → provider:meta | Meta | meta.svg | Meta | meta.svg | Meta | meta.svg
      "my-gpt-6-astra" → owner:team gateway | Team Gateway | - | Team Gateway | - | Team Gateway | -
      "o1" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "o3-mini" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "o365" → provider:claude | Claude | claude.svg | Claude | claude.svg | Claude | claude.svg
      "Qwen/Qwen3.5-Plus" → provider:qwen | Qwen | qwen.svg | Qwen | qwen.svg | Qwen | qwen.svg
      "route/DOUBAO-seed-evolving" → provider:doubao | Doubao | doubao-color.svg | Doubao | doubao-color.svg | Doubao | doubao-color.svg
      "step-3.7-flash" → provider:stepfun | StepFun | stepfun.svg | StepFun | stepfun.svg | StepFun | stepfun.svg
      "step-custom" → owner:custom | custom | - | custom | - | custom | -
      "team/Hy4-Flash" → provider:hunyuan | Hunyuan | hunyuan.svg | Hunyuan | hunyuan.svg | Hunyuan | hunyuan.svg
      "team/o4-mini" → provider:openai | OpenAI | openai.svg | OpenAI | openai.svg | OpenAI | openai.svg
      "z-ai/GLM-5" → provider:zai | Z.ai | zai.svg | Z.ai | zai.svg | Z.ai | zai.svg
      "
    `)
    expect(table(pills)).toMatchInlineSnapshot(`
      "
      "pill en" → All | 89 | -
      "pill en" → Antigravity | 1 | antigravity.svg
      "pill en" → cdpa | 1 | cdpa.svg
      "pill en" → Claude | 5 | claude.svg
      "pill en" → cline | 1 | cline.svg
      "pill en" → codebuddy | 1 | codebuddy.svg
      "pill en" → Codex | 1 | codex.svg
      "pill en" → Cohere | 2 | cohere.svg
      "pill en" → DeepSeek | 2 | deepseek.svg
      "pill en" → Devin | 1 | devin.svg
      "pill en" → Doubao | 2 | doubao-color.svg
      "pill en" → doubaowork | 1 | doubao-color.svg
      "pill en" → Gemini | 6 | gemini.svg
      "pill en" → githubcopilot | 1 | githubcopilot.svg
      "pill en" → Hunyuan | 3 | hunyuan.svg
      "pill en" → Kimi | 4 | kimi.svg
      "pill en" → Meta | 4 | meta.svg
      "pill en" → MiniMax | 2 | minimax.svg
      "pill en" → Mistral | 4 | mistral.svg
      "pill en" → Muse | 2 | muse.svg
      "pill en" → OpenAI | 8 | openai.svg
      "pill en" → opencode | 1 | opencode.svg
      "pill en" → opencode-zen-free | 1 | opencode.svg
      "pill en" → pi | 1 | pi.svg
      "pill en" → QODER | 2 | qoder-color.svg
      "pill en" → Qwen | 2 | qwen.svg
      "pill en" → roocode | 1 | roocode.svg
      "pill en" → StepFun | 2 | stepfun.svg
      "pill en" → trae | 1 | trae-color.svg
      "pill en" → Vertex | 1 | vertex.svg
      "pill en" → workbuddy | 1 | workbuddy.svg
      "pill en" → xAI | 4 | grok.svg
      "pill en" → Xiaomi MiMo | 3 | xiaomimimo.svg
      "pill en" → Z.ai | 7 | zai.svg
      "pill zh" → 全部 | 89 | -
      "pill zh" → Antigravity | 1 | antigravity.svg
      "pill zh" → cdpa | 1 | cdpa.svg
      "pill zh" → Claude | 5 | claude.svg
      "pill zh" → cline | 1 | cline.svg
      "pill zh" → codebuddy | 1 | codebuddy.svg
      "pill zh" → Codex | 1 | codex.svg
      "pill zh" → Cohere | 2 | cohere.svg
      "pill zh" → DeepSeek | 2 | deepseek.svg
      "pill zh" → Devin | 1 | devin.svg
      "pill zh" → Doubao | 2 | doubao-color.svg
      "pill zh" → doubaowork | 1 | doubao-color.svg
      "pill zh" → Gemini | 6 | gemini.svg
      "pill zh" → githubcopilot | 1 | githubcopilot.svg
      "pill zh" → Hunyuan | 3 | hunyuan.svg
      "pill zh" → Kimi | 4 | kimi.svg
      "pill zh" → Meta | 4 | meta.svg
      "pill zh" → MiniMax | 2 | minimax.svg
      "pill zh" → Mistral | 4 | mistral.svg
      "pill zh" → Muse | 2 | muse.svg
      "pill zh" → OpenAI | 8 | openai.svg
      "pill zh" → opencode | 1 | opencode.svg
      "pill zh" → opencode-zen-free | 1 | opencode.svg
      "pill zh" → pi | 1 | pi.svg
      "pill zh" → QODER | 2 | qoder-color.svg
      "pill zh" → Qwen | 2 | qwen.svg
      "pill zh" → roocode | 1 | roocode.svg
      "pill zh" → StepFun | 2 | stepfun.svg
      "pill zh" → trae | 1 | trae-color.svg
      "pill zh" → Vertex | 1 | vertex.svg
      "pill zh" → workbuddy | 1 | workbuddy.svg
      "pill zh" → xAI | 4 | grok.svg
      "pill zh" → Xiaomi MiMo | 3 | xiaomimimo.svg
      "pill zh" → Z.ai | 7 | zai.svg
      "pill zh-TW" → 全部 | 89 | -
      "pill zh-TW" → Antigravity | 1 | antigravity.svg
      "pill zh-TW" → cdpa | 1 | cdpa.svg
      "pill zh-TW" → Claude | 5 | claude.svg
      "pill zh-TW" → cline | 1 | cline.svg
      "pill zh-TW" → codebuddy | 1 | codebuddy.svg
      "pill zh-TW" → Codex | 1 | codex.svg
      "pill zh-TW" → Cohere | 2 | cohere.svg
      "pill zh-TW" → DeepSeek | 2 | deepseek.svg
      "pill zh-TW" → Devin | 1 | devin.svg
      "pill zh-TW" → Doubao | 2 | doubao-color.svg
      "pill zh-TW" → doubaowork | 1 | doubao-color.svg
      "pill zh-TW" → Gemini | 6 | gemini.svg
      "pill zh-TW" → githubcopilot | 1 | githubcopilot.svg
      "pill zh-TW" → Hunyuan | 3 | hunyuan.svg
      "pill zh-TW" → Kimi | 4 | kimi.svg
      "pill zh-TW" → Meta | 4 | meta.svg
      "pill zh-TW" → MiniMax | 2 | minimax.svg
      "pill zh-TW" → Mistral | 4 | mistral.svg
      "pill zh-TW" → Muse | 2 | muse.svg
      "pill zh-TW" → OpenAI | 8 | openai.svg
      "pill zh-TW" → opencode | 1 | opencode.svg
      "pill zh-TW" → opencode-zen-free | 1 | opencode.svg
      "pill zh-TW" → pi | 1 | pi.svg
      "pill zh-TW" → QODER | 2 | qoder-color.svg
      "pill zh-TW" → Qwen | 2 | qwen.svg
      "pill zh-TW" → roocode | 1 | roocode.svg
      "pill zh-TW" → StepFun | 2 | stepfun.svg
      "pill zh-TW" → trae | 1 | trae-color.svg
      "pill zh-TW" → Vertex | 1 | vertex.svg
      "pill zh-TW" → workbuddy | 1 | workbuddy.svg
      "pill zh-TW" → xAI | 4 | grok.svg
      "pill zh-TW" → Xiaomi MiMo | 3 | xiaomimimo.svg
      "pill zh-TW" → Z.ai | 7 | zai.svg
      "
    `)
  })

  it('restores saved model catalog filters', () => {
    const saved = [
      'provider:openai', 'owner:anthropic', 'owner:zcode', 'provider:zai', 'provider:doubaowork', 'provider:opencode-zen-free',
      'provider:vertex', 'provider:qoder', 'owner:cline', 'provider:cdpa', 'owner:custom', 'all',
    ]
    expect(table(saved.map((providerFilter) => {
      localStorage.setItem(MODEL_CATALOG_PREFERENCES_KEY, JSON.stringify({ version: 1, providerFilter }))
      return [providerFilter, loadModelProviderFilter()]
    }))).toMatchInlineSnapshot(`
      "
      "provider:openai" → provider:openai
      "owner:anthropic" → provider:claude
      "owner:zcode" → provider:zai
      "provider:zai" → provider:zai
      "provider:doubaowork" → provider:doubaowork
      "provider:opencode-zen-free" → provider:opencode-zen-free
      "provider:vertex" → provider:vertex
      "provider:qoder" → provider:qoder
      "owner:cline" → provider:cline
      "provider:cdpa" → provider:cdpa
      "owner:custom" → all
      "all" → all
      "
    `)
  })

  it('recognizes models without owners in request events, sessions and ranking', () => {
    expect(table([
      ...MODEL_ONLY_SAMPLES.map((model): [string, string] => [`events ${model}`, modelLogo(model)]),
      ...RANKING_MODEL_SAMPLES.map((model): [string, string] => [`ranking ${model}`, rankingModelLogo(model)]),
    ])).toMatchInlineSnapshot(`
      "
      "events gpt-5" → openai.svg
      "events claude-opus-4" → claude.svg
      "events glm-4" → zai.svg
      "events chat-latest" → -
      "events hybrid-4" → -
      "events custom-model" → -
      "ranking chat-latest" → openai.svg
      "ranking gpt-chat-latest" → openai.svg
      "ranking Chat-Latest" → -
      "ranking team/chat-latest" → -
      "ranking claude-opus-4" → claude.svg
      "ranking custom-model" → -
      "
    `)
  })

  it('maps session clients to avatars', () => {
    expect(table(SESSION_CLIENT_IDS.map((id) => {
      const doc = new DOMParser().parseFromString(renderToStaticMarkup(<ClientIcon id={id} />), 'text/html')
      const img = doc.querySelector('img')
      const logo = img ? assetName(img.getAttribute('src')) : doc.querySelector('svg') ? 'generic' : '-'
      return [id, doc.querySelector('[role="img"]')?.getAttribute('aria-label') ?? '-', logo]
    }))).toMatchInlineSnapshot(`
      "
      "antigravity" → antigravity name | antigravity.svg
      "cdpa" → cdpa name | cdpa.svg
      "claude-code" → claude-code name | claude.svg
      "codex" → codex name | codex.svg
      "codex-cli" → codex-cli name | codex.svg
      "codebuddy" → codebuddy name | codebuddy.svg
      "codegeex" → codegeex name | zai.svg
      "gemini-cli" → gemini-cli name | gemini.svg
      "grok-build" → grok-build name | grok.svg
      "qwen-code" → qwen-code name | qwen.svg
      "opencode" → opencode name | opencode.svg
      "cline" → cline name | cline.svg
      "roo-code" → roo-code name | roocode.svg
      "kimi-cli" → kimi-cli name | kimi.svg
      "pi" → pi name | pi.svg
      "deepseek-harness" → deepseek-harness name | deepseek.svg
      "github-copilot-chat" → github-copilot-chat name | githubcopilot.svg
      "workbuddy" → workbuddy name | workbuddy.svg
      "zcode" → zcode name | zai.svg
      "t3-code" → t3-code name | t3-code.svg
      "orca" → orca name | orca.svg
      "cindy" → cindy name | cindy.svg
      "zed" → zed name | generic
      "continue" → continue name | generic
      "claude" → claude name | generic
      "gemini" → gemini name | generic
      "keeper" → keeper name | generic
      "constructor" → constructor name | generic
      "
    `)
  })

  it('resolves ranking reporting clients', async () => {
    const inputs = [' Keeper ', 'cpa-usage-keeper', 'easy-cliproxyapi', 'ECPA', 'oh-my-cpa', 'omc', 'cpamc', 'constructor']
    const resolved = inputs.map((input): [string, string] => [input, resolveRankingClients([input]).map((client) => `${client.id} ${client.name}`).join(', ') || '-'])
    await i18n.changeLanguage('en')
    const container = await renderInto(<RankingClientBadges clients={['keeper', 'ecpa', 'oh-my-cpa', 'keeper']} />)
    const marks = [...container.querySelectorAll('[data-ranking-client]')].map((mark): [string, string] => [mark.getAttribute('data-ranking-client') ?? '', mark.getAttribute('aria-label') ?? ''])
    expect(table([...resolved, ...marks])).toMatchInlineSnapshot(`
      "
      " Keeper " → keeper Keeper
      "cpa-usage-keeper" → keeper Keeper
      "easy-cliproxyapi" → easy-cliproxyapi EasyCLIProxyAPI
      "ECPA" → easy-cliproxyapi EasyCLIProxyAPI
      "oh-my-cpa" → oh-my-cpa Oh-My-CPA
      "omc" → -
      "cpamc" → -
      "constructor" → -
      "keeper" → Keeper
      "easy-cliproxyapi" → EasyCLIProxyAPI
      "oh-my-cpa" → Oh-My-CPA
      "
    `)
  })
})
