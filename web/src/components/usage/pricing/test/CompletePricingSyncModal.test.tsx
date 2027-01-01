import { selectOption } from './selectOption'
// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelPricingConfig, PricingSyncFetchResponse } from '@/lib/types'
import { CompletePricingSyncModal } from '../CompletePricingSyncModal'
import pricingStyles from '../PricingSettings.module.scss'
import { useNotificationStore } from '@/stores'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (
    params ? `${key}:${JSON.stringify(params)}` : key
  ) }),
}))

const saved: ModelPricingConfig = {
  model: 'provider/gpt', pricing_style: 'openai',
  base_prices: { input: 2, output: 8, cache_read: 0.2, cache_write: 1 },
  model_multiplier: 1.7, conditional_multipliers: [{ key: 'endpoint', value: '/v1/responses', multiplier: 1.2 }],
  branches: [{ id: 'long', name: 'Long', context: { type: 'gt', threshold: 200_000 }, period: { type: 'all' },
    prices: { input: 1, output: 7, cache_read: 0.1, cache_write: 0.8 } }],
}

const preview = (source: 'models-dev' | 'litellm'): PricingSyncFetchResponse => ({
  source,
  matches: [
    { model: 'provider/gpt', matched_model: 'gpt', provider: 'OpenAI', pricing_style: 'claude',
      base_prices: { input: 2.5, output: 9, cache_read: 0, cache_write: 1.5 } },
    { model: 'new/model', matched_model: 'new/model', provider: 'Example', pricing_style: 'claude',
      base_prices: { input: 0, output: 3, cache_read: 0, cache_write: 0 } },
  ],
  unmatched_models: ['local-only'],
})

const deferred = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

const button = (label: string) => {
  const found = [...document.querySelectorAll<HTMLButtonElement>('button')]
    .find((candidate) => candidate.textContent?.trim().startsWith(label))
  expect(found, label).toBeDefined()
  return found!
}

const setInput = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('CompletePricingSyncModal', () => {
  let root: Root
  let container: HTMLDivElement
  let onClose: ReturnType<typeof vi.fn>
  let onRefreshPricing: ReturnType<typeof vi.fn>

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    localStorage.clear()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    onClose = vi.fn()
    onRefreshPricing = vi.fn(async () => true)
    useNotificationStore.getState().clear()
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const renderModal = async (open = true) => {
    await act(async () => root.render(<CompletePricingSyncModal open={open} models={[saved]}
      onClose={onClose} onRefreshPricing={onRefreshPricing} />))
  }

  it('fetches only on demand and applies only selected base prices with the explicit source', async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      requests.push({ path: `${url.pathname}${url.search}`, method: init?.method ?? 'GET',
        body: init?.body ? JSON.parse(String(init.body)) : undefined })
      if (url.pathname.endsWith('/sync/fetch')) return Response.json(preview(url.searchParams.get('source') as 'models-dev' | 'litellm'))
      if (url.pathname.endsWith('/sync/apply')) return Response.json({ models: [saved], config_revision: 8 })
      throw new Error(`unexpected ${url}`)
    })
    await renderModal()
    expect(requests).toHaveLength(0)
    const source = document.querySelector<HTMLButtonElement>('[data-sync-source]')!
    expect(source.closest('label')).toBeNull()
    const [sourceLabelId, sourceValueId] = (source.getAttribute('aria-labelledby') ?? '').split(' ')
    const sourceLabel = document.getElementById(sourceLabelId)!
    expect(sourceLabel.textContent).toBe('usage_stats.pricing_settings_sync_source')
    expect(document.getElementById(sourceValueId)?.textContent).toBe('Models.dev')
    await act(async () => source.click())
    const sourceListbox = document.querySelector<HTMLElement>('[role="listbox"]')
    expect(sourceListbox).not.toBeNull()
    expect(sourceListbox?.getAttribute('aria-labelledby')).toBe(sourceLabel.id)
    await act(async () => {
      sourceLabel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      sourceLabel.click()
    })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
    await selectOption(source, 'LiteLLM')
    expect(requests).toHaveLength(0)
    expect(localStorage.getItem('cpa-pricing-sync-source-v1')).toBe('litellm')
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    expect(requests).toHaveLength(1)
    expect(requests[0].path).toContain('source=litellm')
    expect(document.querySelector('[data-sync-model="provider/gpt"]')?.textContent).toContain('OpenAI')
    expect(document.querySelector('[data-sync-model="provider/gpt"]')?.textContent).toContain('2')
    expect(document.querySelector<HTMLInputElement>('[data-sync-model="provider/gpt"] [data-sync-price="input"]')?.value).toBe('2.5')
    expect(document.body.textContent).toContain('local-only')
    await act(async () => button('usage_stats.pricing_settings_sync_clear_selection').click())
    expect(button('usage_stats.pricing_settings_sync_apply').disabled).toBe(true)
    await act(async () => button('usage_stats.pricing_settings_sync_select_all').click())
    await act(async () => document.querySelector<HTMLInputElement>('[data-sync-model="new/model"] input[type="checkbox"]')!.click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(requests).toHaveLength(2)
    expect(requests[1]).toEqual({ path: '/api/v1/pricing/sync/apply', method: 'POST', body: {
      source: 'litellm', items: [{ model: 'provider/gpt', pricing_style: 'claude',
        base_prices: { input: 2.5, output: 9, cache_read: 0, cache_write: 1.5 } }],
    } })
    expect(onRefreshPricing).toHaveBeenCalledTimes(1)
    expect(useNotificationStore.getState().toasts).toHaveLength(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it.each([['missing', null], ['quoted zero', 0], ['quoted long', 6]] as const)(
    'reviews %s long cache price without replacing it with a fabricated value', async (_label, quote) => {
      const claude: ModelPricingConfig = { ...structuredClone(saved), pricing_style: 'claude',
        base_prices: { ...saved.base_prices, cache_write_long: 7 }, cache_write_default_tier: 'long' }
      const fetched = preview('models-dev')
      fetched.matches[0].base_prices.cache_write_long = quote
      let posted: { items: Array<{ base_prices: { cache_write_long?: number } }> } | undefined
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'http://localhost').pathname
        if (path.endsWith('/sync/fetch')) return Response.json(fetched)
        posted = JSON.parse(String(init?.body))
        return Response.json({ models: [claude], config_revision: 8 })
      })
      await act(async () => root.render(<CompletePricingSyncModal open models={[claude]} onClose={onClose}
        onRefreshPricing={onRefreshPricing} />))
      await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
      const row = document.querySelector('[data-sync-model="provider/gpt"]')!
      expect(row.querySelector<HTMLInputElement>('[data-sync-price="cache_write_long"]')?.value).toBe(quote === null ? '' : String(quote))
      expect(row.textContent).toContain('$7')
      await act(async () => document.querySelector<HTMLInputElement>('[data-sync-model="new/model"] input[type="checkbox"]')!.click())
      await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
      expect(posted?.items).toHaveLength(1)
      if (quote === null) expect(posted?.items[0].base_prices).not.toHaveProperty('cache_write_long')
      else expect(posted?.items[0].base_prices.cache_write_long).toBe(quote)
    },
  )

  it.each([['untouched', false], ['edited zero', true]] as const)(
    'handles the actual models.dev missing 5m quote when %s', async (_label, edit) => {
      const claude: ModelPricingConfig = { ...structuredClone(saved), model: 'claude-opus-4-7-thinking', pricing_style: 'claude',
        base_prices: { ...saved.base_prices, cache_write: 7, cache_write_long: 8 }, cache_write_default_tier: 'long' }
      const fetched: PricingSyncFetchResponse = { source: 'models-dev', unmatched_models: [], matches: [{
        model: claude.model, matched_model: claude.model, provider: '302.AI', pricing_style: 'claude',
        // 真实来源只有 input/output，服务端在预览中保留当前 5m 价并标记缺报价。
        base_prices: { input: 5, output: 25, cache_read: 0, cache_write: 7, cache_write_long: null }, cache_write_unquoted: true,
      }] }
      let posted: { items: Array<{ base_prices: { cache_write: number; cache_write_long?: number }, cache_write_unquoted?: boolean }> } | undefined
      vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const path = new URL(String(input), 'http://localhost').pathname
        if (path.endsWith('/sync/fetch')) return Response.json(fetched)
        posted = JSON.parse(String(init?.body))
        return Response.json({ models: [claude], config_revision: 8 })
      })
      await act(async () => root.render(<CompletePricingSyncModal open models={[claude]} onClose={onClose}
        onRefreshPricing={onRefreshPricing} />))
      await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
      const write = document.querySelector<HTMLInputElement>('[data-sync-price="cache_write"]')!
      expect(write.value).toBe('7')
      if (edit) await setInput(write, '0')
      await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
      expect(posted?.items[0].base_prices.cache_write).toBe(edit ? 0 : 7)
      expect(posted?.items[0].base_prices).not.toHaveProperty('cache_write_long')
      if (edit) expect(posted?.items[0]).not.toHaveProperty('cache_write_unquoted')
      else expect(posted?.items[0].cache_write_unquoted).toBe(true)
    },
  )

  it('aborts source and close requests, ignoring responses that arrive late anyway', async () => {
    const first = deferred<Response>()
    const second = deferred<Response>()
    const signals: AbortSignal[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
      const source = new URL(String(input), 'http://localhost').searchParams.get('source')
      signals.push(init!.signal!)
      return source === 'models-dev' ? first.promise : second.promise
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    const source = document.querySelector<HTMLButtonElement>('[data-sync-source]')!
    await selectOption(source, 'LiteLLM')
    expect(signals[0].aborted).toBe(true)
    await act(async () => first.resolve(Response.json(preview('models-dev'))))
    expect(document.querySelector('[data-sync-model="provider/gpt"]')).toBeNull()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await renderModal(false)
    expect(signals[1].aborted).toBe(true)
    await act(async () => second.resolve(Response.json(preview('litellm'))))
    expect(document.querySelector('[data-sync-model="provider/gpt"]')).toBeNull()
  })

  it('keeps the chosen source after a fetch timeout and allows an explicit retry', async () => {
    let attempts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
      attempts += 1
      return attempts === 1
        ? Response.json({ code: 'price_source_timeout', message: 'Source timed out' }, { status: 504 })
        : Response.json(preview('models-dev'))
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'usage_stats.pricing_settings_sync_timeout' }])
    expect(document.body.textContent).not.toContain('Source timed out')
    expect(document.querySelector<HTMLButtonElement>('[data-sync-source]')?.textContent).toBe('Models.dev')
    expect(document.querySelector('[data-sync-model]')).toBeNull()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    expect(attempts).toBe(2)
    expect(document.querySelectorAll('[data-sync-model]')).toHaveLength(2)
    expect(useNotificationStore.getState().toasts).toEqual([])
  })

  it('keeps the whole selected draft after a field validation failure', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path.endsWith('/sync/fetch')) return Response.json(preview('models-dev'))
      return Response.json({ code: 'invalid_pricing', message: 'Invalid price',
        fields: [{ path: 'items[0].base_prices.input', code: 'invalid' }] }, { status: 400 })
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    const input = document.querySelector<HTMLInputElement>('[data-sync-model="provider/gpt"] [data-sync-price="input"]')!
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input)
    expect(document.querySelectorAll('[data-sync-model]')).toHaveLength(2)
    expect(onClose).not.toHaveBeenCalled()
    expect(onRefreshPricing).not.toHaveBeenCalled()
  })

  it('reports a concurrent pricing_busy response so the list can follow the running task', async () => {
    const onPricingBusy = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path.endsWith('/sync/fetch')) return Response.json(preview('models-dev'))
      return Response.json({ code: 'pricing_busy', message: 'Recalculation running' }, { status: 409 })
    })
    await act(async () => root.render(<CompletePricingSyncModal open models={[saved]} onClose={onClose}
      onRefreshPricing={onRefreshPricing} onPricingBusy={onPricingBusy} />))
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(onPricingBusy).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
    expect(document.querySelectorAll('[data-sync-model]')).toHaveLength(2)
  })

  it('maps selected-item errors to the right row and accepts a corrected explicit zero', async () => {
    const posts: unknown[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path.endsWith('/sync/fetch')) return Response.json(preview('models-dev'))
      posts.push(JSON.parse(String(init?.body)))
      if (posts.length === 1) return Response.json({ code: 'invalid_pricing', message: 'Invalid price',
        fields: [{ path: 'items[0].base_prices.input', code: 'invalid' }] }, { status: 400 })
      return Response.json({ models: [], config_revision: 8 })
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => document.querySelector<HTMLInputElement>('[data-sync-model="provider/gpt"] input[type="checkbox"]')!.click())
    const input = document.querySelector<HTMLInputElement>('[data-sync-model="new/model"] [data-sync-price="input"]')!
    await setInput(input, '')
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(posts).toHaveLength(0)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    await setInput(input, '0')
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(posts).toHaveLength(1)
    expect(posts[0]).toMatchObject({ items: [{ model: 'new/model', base_prices: { input: 0 } }] })
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(input)
    expect(document.querySelector<HTMLInputElement>('[data-sync-model="provider/gpt"] [data-sync-price="input"]')?.getAttribute('aria-invalid')).toBe('false')
    await setInput(input, '0')
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(posts).toHaveLength(2)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('does not close or submit twice while the whole batch is pending', async () => {
    const pending = deferred<Response>()
    let posts = 0
    vi.spyOn(globalThis, 'fetch').mockImplementation((input) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path.endsWith('/sync/fetch')) return Promise.resolve(Response.json(preview('models-dev')))
      posts += 1
      return pending.promise
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(button('common.cancel').disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[aria-label="common.close"]')?.disabled).toBe(true)
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(posts).toBe(1)
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => pending.resolve(Response.json({ models: [], config_revision: 8 })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('reconciles a lost apply response with GET without retrying POST or claiming a commit receipt', async () => {
    const methods: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname
      methods.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.endsWith('/sync/fetch')) return Response.json(preview('models-dev'))
      if (path.endsWith('/sync/apply')) throw new TypeError('connection lost')
      if (path.endsWith('/pricing/models')) return Response.json({ models: [{ ...saved,
        base_prices: { input: 2.5, output: 9, cache_read: 0, cache_write: 1.5 } },
        { model: 'new/model', pricing_style: 'claude', base_prices: { input: 0, output: 3, cache_read: 0, cache_write: 0 },
          model_multiplier: 1, conditional_multipliers: [], branches: [] }], config_revision: 9 })
      throw new Error(`unexpected ${path}`)
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(methods.filter((method) => method === 'POST /api/v1/pricing/sync/apply')).toHaveLength(1)
    expect(methods).toContain('GET /api/v1/pricing/models')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: 'usage_stats.pricing_settings_sync_current_matches' }])
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each(['different', 'failed'])('keeps the draft when readback is %s after an unknown result', async (readback) => {
    const methods: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname
      methods.push(`${init?.method ?? 'GET'} ${path}`)
      if (path.endsWith('/sync/fetch')) return Response.json(preview('models-dev'))
      if (path.endsWith('/sync/apply')) throw new TypeError('connection lost')
      if (readback === 'failed') return Response.json({ code: 'internal_error', message: 'read failed' }, { status: 500 })
      return Response.json({ models: [saved], config_revision: 7 })
    })
    await renderModal()
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(methods.filter((method) => method === 'POST /api/v1/pricing/sync/apply')).toHaveLength(1)
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: 'usage_stats.pricing_settings_sync_result_unknown' }])
    expect(document.querySelectorAll('[data-sync-model]')).toHaveLength(2)
    expect(onClose).not.toHaveBeenCalled()
  })

  it.each([
    [null, 'usage_stats.pricing_settings_sync_result_unknown'],
    ['short', 'usage_stats.pricing_settings_sync_current_matches'],
    ['long', 'usage_stats.pricing_settings_sync_current_matches'],
  ] as const)('requires non-empty cache_write_default_tier on readback (%s) when cache_write_long is applied', async (tier, expectedKey) => {
    const basePrices = { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75, cache_write_long: 6 }
    const existing: ModelPricingConfig = {
      ...structuredClone(saved),
      model: 'claude-sonnet',
      pricing_style: 'claude',
      base_prices: basePrices,
      cache_write_default_tier: tier === 'long' ? 'long' : null,
    }
    const fetched: PricingSyncFetchResponse = {
      source: 'models-dev',
      unmatched_models: [],
      matches: [{
        model: existing.model,
        matched_model: existing.model,
        provider: 'Anthropic',
        pricing_style: 'claude',
        base_prices: basePrices,
      }],
    }
    let posted: { items: Array<{ base_prices: { cache_write_long?: number } }> } | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path.endsWith('/sync/fetch')) return Response.json(fetched)
      if (path.endsWith('/sync/apply')) {
        posted = JSON.parse(String(init?.body))
        throw new TypeError('connection lost')
      }
      if (path.endsWith('/pricing/models')) {
        return Response.json({ models: [{ ...existing, cache_write_default_tier: tier }], config_revision: 10 })
      }
      throw new Error(`unexpected ${path}`)
    })
    await act(async () => root.render(<CompletePricingSyncModal open models={[existing]} onClose={onClose}
      onRefreshPricing={onRefreshPricing} />))
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())
    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(posted?.items[0].base_prices.cache_write_long).toBe(6)
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: expectedKey }])
    expect(onClose).not.toHaveBeenCalled()
  })

  it('displays 30m/12h badges for OpenAI tiered quotes, 5m/1h for Claude, and 4 columns for flat models', async () => {
    const existingModels: ModelPricingConfig[] = [
      { ...structuredClone(saved), model: 'gpt-6-existing-tiered', pricing_style: 'openai', cache_write_default_tier: 'short',
        base_prices: { input: 10, output: 30, cache_read: 1, cache_write: 12.5, cache_write_long: 25 } },
      { ...structuredClone(saved), model: 'claude-flat', pricing_style: 'claude', cache_write_default_tier: null,
        base_prices: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75, cache_write_long: null } },
      { ...structuredClone(saved), model: 'gpt-4o-flat', pricing_style: 'openai', cache_write_default_tier: null,
        base_prices: { input: 2.5, output: 10, cache_read: 1.25, cache_write: 0, cache_write_long: null } },
    ]
    const fetched: PricingSyncFetchResponse = {
      source: 'litellm',
      unmatched_models: [],
      matches: [
        // 1. 新建 OpenAI 带 12h 报价 -> 展示 5 列并标 30m / 12h。
        { model: 'gpt-6-new', matched_model: 'gpt-6', provider: 'openai', pricing_style: 'openai',
          base_prices: { input: 10, output: 30, cache_read: 1, cache_write: 12.5, cache_write_long: 25 } },
        // 2. 存量已开启分层的 OpenAI 缺长档报价 -> 仍展示 5 列 30m / 12h，长档留空，提交省略。
        { model: 'gpt-6-existing-tiered', matched_model: 'gpt-6', provider: 'openai', pricing_style: 'openai',
          base_prices: { input: 10, output: 30, cache_read: 1, cache_write: 12.5, cache_write_long: null } },
        // 3. 存量已关闭分层的 Claude 带 1h 报价 -> 展示 5 列 5m / 1h，状态为 changed。
        { model: 'claude-flat', matched_model: 'claude-sonnet', provider: 'anthropic', pricing_style: 'claude',
          base_prices: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75, cache_write_long: 6 } },
        // 4. 存量未开启分层的 OpenAI 且无长档报价 -> 保持 4 列无时长徽标。
        { model: 'gpt-4o-flat', matched_model: 'gpt-4o', provider: 'openai', pricing_style: 'openai',
          base_prices: { input: 2.5, output: 10, cache_read: 1.25, cache_write: 0, cache_write_long: null } },
      ],
    }
    let posted: { items: Array<{ model: string; base_prices: { cache_write_long?: number } }> } | undefined
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const path = new URL(String(input), 'http://localhost').pathname
      if (path.endsWith('/sync/fetch')) return Response.json(fetched)
      posted = JSON.parse(String(init?.body))
      return Response.json({ models: existingModels, config_revision: 12 })
    })
    await act(async () => root.render(<CompletePricingSyncModal open models={existingModels} onClose={onClose}
      onRefreshPricing={onRefreshPricing} />))
    await selectOption(document.querySelector<HTMLButtonElement>('[data-sync-source]')!, 'LiteLLM')
    await act(async () => button('usage_stats.pricing_settings_sync_fetch').click())

    const badgesOf = (model: string) => [...document.querySelector(`[data-sync-model="${model}"]`)!.querySelectorAll(`.${pricingStyles.priceDurationBadge}`)]
      .map((el) => el.textContent)
    const inputsOf = (model: string) => [...document.querySelector(`[data-sync-model="${model}"]`)!.querySelectorAll<HTMLInputElement>('[data-sync-price]')]
      .map((el) => el.dataset.syncPrice)

    expect(inputsOf('gpt-6-new')).toEqual(['input', 'output', 'cache_read', 'cache_write', 'cache_write_long'])
    expect(badgesOf('gpt-6-new')).toEqual(['30m', '12h'])
    expect(document.querySelector<HTMLInputElement>('[data-sync-model="gpt-6-new"] [data-sync-price="cache_write_long"]')?.value).toBe('25')

    expect(inputsOf('gpt-6-existing-tiered')).toEqual(['input', 'output', 'cache_read', 'cache_write', 'cache_write_long'])
    expect(badgesOf('gpt-6-existing-tiered')).toEqual(['30m', '12h'])
    expect(document.querySelector<HTMLInputElement>('[data-sync-model="gpt-6-existing-tiered"] [data-sync-price="cache_write_long"]')?.value).toBe('')
    expect(document.querySelector('[data-sync-model="gpt-6-existing-tiered"]')?.textContent).toContain('$25')

    expect(inputsOf('claude-flat')).toEqual(['input', 'output', 'cache_read', 'cache_write', 'cache_write_long'])
    expect(badgesOf('claude-flat')).toEqual(['5m', '1h'])
    expect(document.querySelector('[data-sync-model="claude-flat"]')?.textContent).toContain('usage_stats.pricing_settings_sync_changed')

    expect(inputsOf('gpt-4o-flat')).toEqual(['input', 'output', 'cache_read', 'cache_write'])
    expect(badgesOf('gpt-4o-flat')).toEqual([])

    await act(async () => button('usage_stats.pricing_settings_sync_apply').click())
    expect(posted?.items).toHaveLength(4)
    expect(posted?.items[0].base_prices.cache_write_long).toBe(25)
    expect(posted?.items[1].base_prices).not.toHaveProperty('cache_write_long')
    expect(posted?.items[2].base_prices.cache_write_long).toBe(6)
    expect(posted?.items[3].base_prices).not.toHaveProperty('cache_write_long')
  })
})
