import { describe, expect, it } from 'vitest'
import i18n, { SUPPORTED_LANGUAGES } from '@/i18n'
import { resolveCredentialBrand, resolveModelBrand, resolveRankingModelBrand, resolveSessionClientBrand, resolveSourceBrand } from '..'
import { BRAND_DEFINITIONS, type BrandDefinition } from '../registry'

const definitions = Object.entries(BRAND_DEFINITIONS) as Array<[string, BrandDefinition]>
const ICON_ASSETS = new Set(Object.values(import.meta.glob<string>('../../../assets/icons/*.{svg,webp}', { eager: true, import: 'default' })))
const ALIAS_FIELDS = ['types', 'owners', 'credentialTypes', 'rankingModels', 'sessionClients', 'rankingClients'] as const

// 每条模型规则至少一个样本；新增规则必须同时补样本，并证明样本只命中自己的规则。
const MODEL_SAMPLES: Record<string, string[]> = {
  openai: ['gpt-5', 'chatgpt-4o-latest', 'codex-mini-latest', 'o1', 'o3-mini', 'o4-mini'],
  claude: ['claude-sonnet-4-6'],
  cohere: ['command-a-plus'],
  deepseek: ['deepseek-chat'],
  doubao: ['doubao-seed'],
  gemini: ['gemini-3-pro'],
  hunyuan: ['hunyuan-t1', 'hy4-flash'],
  kimi: ['kimi-k2', 'moonshot-v1'],
  meta: ['llama3.1', 'meta-llama-3.1'],
  minimax: ['minimax-m2'],
  mistral: ['mistral-large', 'mixtral-8x7b', 'codestral-latest', 'ministral-8b', 'devstral-small', 'pixtral-12b', 'magistral-medium', 'voxtral-mini'],
  muse: ['muse-spark'],
  qwen: ['qwen3'],
  stepfun: ['step-3'],
  xai: ['grok-4'],
  xiaomimimo: ['mimo-v2'],
  zai: ['glm-5', 'chatglm3-6b'],
}
const MODEL_LOOKALIKES = ['hybrid-4', 'step-custom', 'mimosa', 'command-agent', 'chat-latest', 'gptish', 'o365', 'claudette', 'museum', 'my-gpt-6']

describe('brand registry', () => {
  it('names every entry, with translations for localized names', () => {
    for (const [id, definition] of definitions) {
      expect(definition.name.trim(), id).not.toBe('')
      for (const language of SUPPORTED_LANGUAGES) {
        if (definition.nameKey) expect(i18n.getResource(language, 'translation', definition.nameKey), `${id} ${language}`).toMatch(/\S/)
      }
    }
  })

  it('gives brands and clients their own icon asset and products a brand logo', () => {
    for (const [id, definition] of definitions) {
      const { logo } = definition
      if (definition.kind === 'product') {
        expect(typeof logo, id).toBe('string')
        const owner = BRAND_DEFINITIONS[logo as keyof typeof BRAND_DEFINITIONS] as BrandDefinition | undefined
        expect(owner?.kind, id).not.toBe('product')
        expect(typeof owner?.logo, id).toBe('object')
        continue
      }
      expect(typeof logo, id).toBe('object')
      if (typeof logo !== 'object') continue
      expect(ICON_ASSETS.has(logo.src), id).toBe(true)
      if (logo.darkSrc) expect(ICON_ASSETS.has(logo.darkSrc), id).toBe(true)
      // 品牌头像都由注册表给出底色和缩放；自带底色的客户端头像两者都不设。
      if (definition.kind === 'brand') expect([logo.background, logo.scale].every((value) => value !== undefined), id).toBe(true)
      else if (!logo.shape) expect(logo.background === undefined, id).toBe(logo.scale === undefined)
    }
  })

  it('registers each alias once per input kind in normalized form', () => {
    for (const field of ALIAS_FIELDS) {
      const aliases = definitions.flatMap(([, definition]) => [...definition[field] ?? []])
      expect(aliases.filter((alias) => alias !== alias.trim().toLowerCase() || !alias), field).toEqual([])
      expect(aliases.filter((alias, index) => aliases.indexOf(alias) !== index), field).toEqual([])
    }
  })

  it('keeps clients out of model and credential matching', () => {
    for (const [id, definition] of definitions.filter(([, definition]) => definition.kind === 'client')) {
      expect([definition.types, definition.owners, definition.credentialTypes, definition.model, definition.rankingModels], id).toEqual([undefined, undefined, undefined, undefined, undefined])
    }
  })

  it('matches each model family sample to exactly one rule', () => {
    const rules = definitions.flatMap(([id, definition]) => definition.model ? [[id, definition.model] as const] : [])
    expect(rules.map(([id]) => id).sort()).toEqual(Object.keys(MODEL_SAMPLES).sort())
    for (const [id, samples] of Object.entries(MODEL_SAMPLES)) {
      for (const sample of samples) expect(rules.filter(([, pattern]) => pattern.test(sample)).map(([match]) => match), sample).toEqual([id])
    }
    for (const sample of MODEL_LOOKALIKES) expect(rules.filter(([, pattern]) => pattern.test(sample)), sample).toEqual([])
  })
})

describe('brand resolvers', () => {
  it('normalizes supported Gemini aliases', () => {
    expect(resolveSourceBrand('gemini-cli')?.id).toBe('gemini')
    expect(resolveSourceBrand('gemini-interactions')?.id).toBe('gemini')
  })

  it.each(['kimi', 'kimi-ai', 'kimi.ai', 'kimi.com'])('trims and lowercases %s to the Kimi brand', (type) => {
    expect(resolveSourceBrand(` ${type.toUpperCase()} `)?.id).toBe('kimi')
  })

  it.each(['glm', 'chatglm', 'zai', 'z.ai', 'z-ai', 'zhipu'])('uses the Z.ai brand for %s', (type) => {
    expect(resolveSourceBrand(` ${type.toUpperCase()} `)?.id).toBe('zai')
  })

  it('keeps products separate from the brand whose logo they borrow', () => {
    const zcode = resolveSourceBrand('zcode')
    expect(zcode).toMatchObject({ id: 'zcode', kind: 'product', name: 'ZCode' })
    expect(zcode?.logo.id).toBe('zai')
    expect(resolveSourceBrand('doubaowork')).toMatchObject({ id: 'doubaowork', nameKey: 'brands.doubaowork', logo: { id: 'doubao' } })
    // ZCode 渠道的模型仍归 Z.ai。
    expect(resolveModelBrand('auto', 'zcode')?.id).toBe('zai')
  })

  it('does not assign logos to plugin-only, client or unsupported identity types', () => {
    for (const type of ['gemini-cli-code-assist', 'iflow', 'future-provider', 'constructor', '__proto__', 'kimi-future', 'cline', 'cdpa', 't3-code', 'keeper', '', undefined]) {
      expect(resolveSourceBrand(type)).toBeUndefined()
      expect(resolveCredentialBrand(type)).toBeUndefined()
      expect(resolveModelBrand('custom-model', type)).toBeUndefined()
    }
  })

  it('recognizes the CPA GitHub Copilot channel as the GitHub Copilot brand', () => {
    for (const resolve of [resolveSourceBrand, resolveCredentialBrand]) expect(resolve('copilot')?.id).toBe('githubcopilot')
    expect(resolveModelBrand('mai-code-2', 'copilot')?.id).toBe('githubcopilot')
    // 已知家族的模型仍按模型前缀归类，不因经由 Copilot 渠道而改变。
    expect(resolveModelBrand('claude-opus-5', 'copilot')?.id).toBe('claude')
    expect(resolveSessionClientBrand('github-copilot-chat')).toMatchObject({ id: 'github-copilot-chat', kind: 'product', logo: { id: 'githubcopilot' } })
  })

  it('shows Meta authentication files as Muse without changing other contexts', () => {
    expect(resolveCredentialBrand('meta')?.id).toBe('muse')
    expect(resolveSourceBrand('meta')?.id).toBe('meta')
    expect(resolveModelBrand('custom-model', 'meta')?.id).toBe('meta')
  })

  it('accepts model owner aliases only for models', () => {
    expect(resolveModelBrand('custom-model', 'Anthropic')?.id).toBe('claude')
    expect(resolveSourceBrand('anthropic')).toBeUndefined()
  })

  it('recognizes chat-latest only in the ranking catalog', () => {
    expect(resolveRankingModelBrand('chat-latest')?.id).toBe('openai')
    expect(resolveModelBrand('chat-latest')).toBeUndefined()
    expect(resolveRankingModelBrand('team/chat-latest')).toBeUndefined()
  })

  it('matches session clients by their exact backend ID', () => {
    expect(resolveSessionClientBrand('claude-code')).toMatchObject({ id: 'claude-code', logo: { id: 'claude' } })
    expect(resolveSessionClientBrand('roo-code')?.id).toBe('roocode')
    expect(resolveSessionClientBrand('claude')).toBeUndefined()
    expect(resolveSessionClientBrand('constructor')).toBeUndefined()
  })
})
