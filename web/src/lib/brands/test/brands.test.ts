import { describe, expect, it } from 'vitest'
import { resolveCredentialBrand, resolveModelBrand, resolveRankingModelBrand, resolveSessionClientBrand, resolveSourceBrand } from '..'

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
