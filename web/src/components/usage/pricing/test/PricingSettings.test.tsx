import { selectOption } from './selectOption'
// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, createRef, forwardRef } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModelPricingConfig, PricingRecalculationTask } from '@/lib/types'
import { ModelCatalog as ModelCatalogView, type ModelCatalogHandle } from '../../models/ModelCatalog'
import { useModelCatalogData } from '../../models/useModelCatalogData'
import { useModelPricingData } from '../../hooks/useModelPricingData'
import { PricingSettings as PricingSettingsView, type PricingSettingsHandle, type PricingSettingsProps } from '../PricingSettings'
import badgeStyles from '@/components/ui/Badge.module.scss'
import pricingStyles from '../PricingSettings.module.scss'
import { useNotificationStore } from '@/stores'

vi.mock('react-i18next', () => ({
  Trans: ({ i18nKey, values }: { i18nKey: string; values: Record<string, number> }) => `${i18nKey}:${JSON.stringify(values)}`,
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (
    params ? `${key}:${JSON.stringify(params)}` : key
  ) }),
}))

const ModelCatalog = forwardRef<ModelCatalogHandle>(function ModelCatalogFixture(_, ref) {
  const catalog = useModelCatalogData()
  return <ModelCatalogView ref={ref} catalog={catalog} />
})

const PricingSettings = forwardRef<PricingSettingsHandle, Omit<PricingSettingsProps, 'pricing'>>(function PricingSettingsFixture(
  { enabled = true, onAuthRequired, ...props }, ref,
) {
  const pricing = useModelPricingData({ enabled, onAuthRequired })
  return <PricingSettingsView {...props} ref={ref} pricing={pricing} enabled={enabled} onAuthRequired={onAuthRequired} />
})

const existing: ModelPricingConfig = {
  model: 'provider/claude-sonnet', pricing_style: 'claude',
  cache_write_default_tier: 'short',
  base_prices: { input: 3, output: 15, cache_read: 0.3, cache_write: 3.75 },
  model_multiplier: 1.4,
  conditional_multipliers: [
    { key: 'reasoning_effort', value: 'xhigh', multiplier: 1.2 },
    { key: 'endpoint', value: '/v1/responses', multiplier: 1.1 },
  ],
  branches: [{
    id: 'saved-branch', name: 'Long context', context: { type: 'gt', threshold: 200_000 },
    period: { type: 'all' },
    prices: { input: 2.5, output: 12, cache_read: 0.25, cache_write: 3 },
  }],
}

const runningTask: PricingRecalculationTask = {
  task_id: 'running-1', status: 'running', stage: 'events', start_at: '2026-09-22T09:30:00+05:30',
  end_at: '2026-09-23T09:30:00+05:30', config_revision: 7, processed_count: 4,
  total_count: 8, updated_at: '2026-09-23T09:31:00+05:30', error: null,
}

const setInput = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

const button = (label: string) => {
  const found = [...document.body.querySelectorAll<HTMLButtonElement>('button')]
    .find((candidate) => candidate.textContent?.trim() === label)
  expect(found, label).toBeDefined()
  return found!
}

const openDetails = async (selector: string) => {
  const details = document.querySelector<HTMLDetailsElement>(selector)!
  expect(details, selector).not.toBeNull()
  if (!details.open) await act(async () => details.querySelector('summary')!.click())
  expect(details.open).toBe(true)
  return details
}

describe('PricingSettings', () => {
  let container: HTMLDivElement
  let root: Root
  let configs: ModelPricingConfig[]
  let modelOptions: string[]
  let revision: number
  let currentTask: PricingRecalculationTask | null
  let writes: Array<{ method: string; url: URL; body?: ModelPricingConfig }>
  let failReads: boolean
  const toasts = () => useNotificationStore.getState().toasts

  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    configs = [structuredClone(existing)]
    modelOptions = ['provider/claude-sonnet', 'openai/gpt-5', 'gemini/3']
    revision = 7
    currentTask = null
    writes = []
    failReads = false
    useNotificationStore.getState().clear()
    vi.stubGlobal('window', window)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/pricing/model-options')) {
        return Response.json({ models: modelOptions })
      }
      if (url.pathname.endsWith('/pricing/recalculations/current')) return Response.json(currentTask)
      if (url.pathname === '/api/v1/models') return Response.json({ data: [
        { id: 'claude-model', owned_by: 'anthropic' }, { id: 'gpt-model' },
      ] })
      if (!url.pathname.endsWith('/pricing/models')) throw new Error(`unexpected pricing request ${url}`)
      if (init?.method === 'PUT') {
        const config = JSON.parse(String(init.body)) as ModelPricingConfig
        writes.push({ method: 'PUT', url, body: config })
        configs = [...configs.filter((item) => item.model !== config.model), config]
        revision++
        return Response.json({ model: config.model, config_revision: revision })
      }
      if (init?.method === 'DELETE') {
        writes.push({ method: 'DELETE', url })
        configs = configs.filter((item) => item.model !== url.searchParams.get('model'))
        revision++
        return Response.json({ config_revision: revision })
      }
      if (failReads) return Response.json({ error: 'raw upstream text' }, { status: 500 })
      return Response.json({ models: configs, config_revision: revision })
    })
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  const renderSettings = async (props: Partial<Parameters<typeof PricingSettings>[0]> = {}) => {
    await act(async () => root.render(<PricingSettings {...props} />))
  }

  const priceCount = () => container.querySelector('h2')?.nextElementSibling

  it('places the saved price count beside the title using the shared CountBadge', async () => {
    await renderSettings()
    expect(container.querySelector('h2')?.textContent).toBe('usage_stats.model_price_settings_title')
    expect(priceCount()?.textContent).toBe('1')
    expect(priceCount()?.classList.contains(badgeStyles.countBadge)).toBe(true)
    expect(container.textContent).not.toContain('usage_stats.saved_prices')
    expect(container.textContent).toContain('usage_stats.pricing_settings_price_unit')
  })

  it('keeps one cache write column showing paired values only when tiered cache is enabled', async () => {
    configs = [
      { ...structuredClone(existing), model: 'claude-null', cache_write_default_tier: 'short', base_prices: { ...existing.base_prices, cache_write: 0, cache_write_long: null } },
      { ...structuredClone(existing), model: 'claude-zero', cache_write_default_tier: 'short', base_prices: { ...existing.base_prices, cache_write: 3.75, cache_write_long: 0 } },
      { ...structuredClone(existing), model: 'claude-priced', cache_write_default_tier: 'long', base_prices: { ...existing.base_prices, cache_write: 3.75, cache_write_long: 6 } },
      { ...structuredClone(existing), model: 'claude-flat', cache_write_default_tier: null, base_prices: { ...existing.base_prices, cache_write: 3.75, cache_write_long: 6 } },
      { ...structuredClone(existing), model: 'openai-tiered', pricing_style: 'openai', cache_write_default_tier: 'short', base_prices: { ...existing.base_prices, cache_write: 12.5, cache_write_long: 25 } },
      { ...structuredClone(existing), model: 'openai-single', pricing_style: 'openai', cache_write_default_tier: null, base_prices: { ...existing.base_prices, cache_write: 2, cache_write_long: 9 } },
    ]
    await renderSettings()
    for (const [model, value] of [
      ['claude-null', '$0 / —'],
      ['claude-zero', '$3.75 / $0'],
      ['claude-priced', '$3.75 / $6'],
      ['claude-flat', '$3.75'],
      ['openai-tiered', '$12.5 / $25'],
      ['openai-single', '$2'],
    ]) {
      const card = [...container.querySelectorAll('article')].find((item) => item.querySelector('strong')?.textContent === model)!
      expect(card).toBeDefined()
      const prices = card.querySelector(`.${pricingStyles.modelPrices}`)!
      expect(prices.children).toHaveLength(4)
      const cacheWrite = prices.children[3]
      expect(cacheWrite.querySelector('span')?.textContent).toBe('usage_stats.pricing_settings_cache_write')
      expect(cacheWrite.querySelector('strong')?.textContent).toBe(value)
    }
  })

  it('filters the complete list locally by model name without changing the total or making requests', async () => {
    configs.push({ ...structuredClone(existing), model: 'openai/gpt-5' }, { ...structuredClone(existing), model: 'fast-alias' })
    await renderSettings()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    expect(input).not.toBeNull()
    const requestCount = vi.mocked(globalThis.fetch).mock.calls.length
    const names = () => [...container.querySelectorAll('article')].map((card) => card.querySelector('strong')?.textContent)
    const list = container.querySelector('article')!.parentElement!
    list.scrollTop = 200
    await setInput(input, '  GPT-5  ')
    expect(names()).toEqual(['openai/gpt-5'])
    expect(list.scrollTop).toBe(0)
    await setInput(input, 'PROVIDER/')
    expect(names()).toEqual(['provider/claude-sonnet'])
    await setInput(input, 'claude')
    expect(names()).toEqual(['provider/claude-sonnet'])
    await setInput(input, 'no-match')
    expect(names()).toEqual([])
    expect(container.textContent).toContain('usage_stats.models_no_matches')
    expect(container.textContent).not.toContain('usage_stats.model_price_empty')
    const clear = button('usage_stats.models_clear_filters')
    clear.focus()
    expect(document.activeElement).toBe(clear)
    await act(async () => clear.click())
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('')
    expect(names()).toHaveLength(3)
    await setInput(input, '   ')
    expect(names()).toHaveLength(3)
    expect(priceCount()?.textContent).toBe('3')
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(requestCount)
  })

  it('restores focus to each card independently without stealing it during refresh or input', async () => {
    localStorage.clear()
    const modelRef = createRef<ModelCatalogHandle>()
    const pricingRef = createRef<PricingSettingsHandle>()
    const page = () => <><ModelCatalog ref={modelRef} /><PricingSettings ref={pricingRef} /></>
    await act(async () => root.render(page()))
    const modelCard = container.querySelector<HTMLElement>('section[aria-label="usage_stats.models_catalog_title"]')!
    const pricingCard = container.querySelector<HTMLElement>('section[aria-label="usage_stats.model_price_settings_title"]')!
    const modelInput = modelCard.querySelector<HTMLInputElement>('input[type="search"]')!
    const pricingInput = pricingCard.querySelector<HTMLInputElement>('input[type="search"]')!
    const claude = [...modelCard.querySelectorAll('button')].find((item) => item.textContent?.includes('Claude'))!
    await act(async () => claude.click())
    claude.focus()
    await setInput(modelInput, 'no-model')
    await setInput(pricingInput, 'no-price')
    expect(document.activeElement).toBe(claude)
    await act(async () => Promise.all([modelRef.current!.refresh(), pricingRef.current!.refresh()]))
    await act(async () => root.render(page()))
    expect(document.activeElement).toBe(claude)
    const modelClear = [...modelCard.querySelectorAll('button')].find((item) => item.textContent?.includes('usage_stats.models_clear_filters'))!
    modelClear.focus()
    expect(document.activeElement).toBe(modelClear)
    await act(async () => modelClear.click())
    expect(document.activeElement).toBe(modelInput)
    expect(modelInput.value).toBe('')
    expect(modelCard.querySelector('button[aria-pressed="true"]')?.textContent).toContain('usage_stats.models_all')
    expect(modelCard.querySelectorAll('article')).toHaveLength(2)
    expect(pricingInput.value).toBe('no-price')
    expect(pricingCard.querySelectorAll('article')).toHaveLength(0)
    await setInput(modelInput, 'gpt')
    const openai = [...modelCard.querySelectorAll('button')].find((item) => item.textContent?.includes('OpenAI'))!
    await act(async () => openai.click())
    const pricingClear = [...pricingCard.querySelectorAll('button')].find((item) => item.textContent?.includes('usage_stats.models_clear_filters'))!
    pricingClear.focus()
    expect(document.activeElement).toBe(pricingClear)
    await act(async () => pricingClear.click())
    expect(document.activeElement).toBe(pricingInput)
    expect(pricingInput.value).toBe('')
    expect(pricingCard.querySelectorAll('article')).toHaveLength(1)
    expect(modelInput.value).toBe('gpt')
    expect(openai.getAttribute('aria-pressed')).toBe('true')
    expect(modelCard.querySelectorAll('article')).toHaveLength(1)
    expect(modelCard.querySelector('h3')?.textContent).toBe('gpt-model')
  })

  it('keeps all saved models excluded from the add picker while search hides some rows', async () => {
    configs.push({ ...structuredClone(existing), model: 'openai/gpt-5' })
    await renderSettings()
    await setInput(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'claude')
    await act(async () => button('usage_stats.pricing_settings_add').click())
    expect(document.querySelector('[data-pricing-field="model"]')?.textContent).toBe('gemini/3')
    expect(priceCount()?.textContent).toBe('2')
  })

  it('retains the name query after editing and reloading saved prices', async () => {
    configs.push({ ...structuredClone(existing), model: 'openai/gpt-5' })
    await renderSettings()
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await setInput(input, 'sonnet')
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '4.5')
    await act(async () => button('common.save').click())
    expect(input.value).toBe('sonnet')
    expect(container.querySelectorAll('article')).toHaveLength(1)
    expect(container.querySelector('article')?.textContent).toContain('$4.5')
    expect(priceCount()?.textContent).toBe('2')
  })

  it('distinguishes an empty saved list from a search with no matches', async () => {
    configs = []
    await renderSettings()
    await setInput(container.querySelector<HTMLInputElement>('input[type="search"]')!, 'anything')
    expect(container.textContent).toContain('usage_stats.model_price_empty')
    expect(container.textContent).not.toContain('usage_stats.models_no_matches')
    expect(priceCount()?.textContent).toBe('0')
  })

  it('loads complete saved prices and adds a model with free-text conditions in one save', async () => {
    await renderSettings()
    expect(document.body.textContent).toContain('provider/claude-sonnet')
    await act(async () => button('usage_stats.pricing_settings_add').click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const modelSelect = dialog.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')!
    const inputPrice = dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!
    expect(modelSelect.compareDocumentPosition(inputPrice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(modelSelect.textContent).toBe('openai/gpt-5')
    expect(inputPrice.getAttribute('aria-invalid')).not.toBe('true')
    for (const [field, value] of Object.entries({ input: '1.25', output: '10', cache_read: '0.125', cache_write: '0' })) {
      await setInput(dialog.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${field}"]`)!, value)
    }
    await openDetails('[data-pricing-conditions]')
    await act(async () => button('usage_stats.pricing_settings_add_condition').click())
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].key"]')!, 'reasoning_effort')
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].value"]')!, 'xhigh')
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].multiplier"]')!, '1.5')
    await act(async () => button('common.save').click())

    expect(writes).toHaveLength(1)
    expect(writes[0].body).toEqual({
      model: 'openai/gpt-5', pricing_style: 'openai',
      base_prices: { input: 1.25, output: 10, cache_read: 0.125, cache_write: 0 },
      cache_write_default_tier: null,
      model_multiplier: 1,
      conditional_multipliers: [{ key: 'reasoning_effort', value: 'xhigh', multiplier: 1.5 }],
      branches: [],
    })
    expect(document.body.textContent).toContain('openai/gpt-5')
    expect(priceCount()?.textContent).toBe('2')
  })

  it('discards an edit draft and later saves the original branches and legal condition values', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')).toBeNull()
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].value"]')?.value).toBe('xhigh')
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[1].key"]')?.value).toBe('endpoint')
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[1].value"]')?.value).toBe('/v1/responses')
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '99')
    await act(async () => button('common.cancel').click())
    expect(writes).toHaveLength(0)

    await act(async () => button('common.edit').click())
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')?.value).toBe('3')
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '4.5')
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.base_prices.input).toBe(4.5)
    expect(writes[0].body?.conditional_multipliers).toEqual(existing.conditional_multipliers)
    expect(writes[0].body?.branches).toEqual([{ ...existing.branches[0], days: 'all' }])
  })

  it('keeps an unsaved price while switching new-model candidates and discards it on cancel', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_add').click())
    let dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '1.75')
    await act(async () => button('common.save').click())
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.output"]')?.getAttribute('aria-invalid')).toBe('true')
    const select = dialog.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')!
    await selectOption(select, 'gemini/3')
    expect(select.textContent).toBe('gemini/3')
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')?.value).toBe('1.75')
    expect(dialog.querySelector('[aria-invalid="true"]')).toBeNull()
    expect(dialog.querySelector('[data-shake]')).toBeNull()
    await act(async () => button('common.cancel').click())
    expect(writes).toHaveLength(0)

    await act(async () => button('usage_stats.pricing_settings_add').click())
    dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')?.value).toBe('')
    expect(dialog.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')?.textContent).toBe('openai/gpt-5')
  })

  it('filters add candidates by keyword and reports when none match', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_add').click())
    const select = document.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')!
    const options = () => [...document.querySelectorAll('[role="option"]')].map((option) => option.textContent)
    await act(async () => select.click())
    expect(options()).toEqual(['openai/gpt-5', 'gemini/3'])
    const query = document.querySelector<HTMLInputElement>('[role="combobox"]')!
    await setInput(query, 'claude')
    expect(options()).toEqual([])
    expect(document.querySelector('[data-select-dropdown]')?.textContent).toContain('usage_stats.models_no_matches')
    await setInput(query, 'GEMINI')
    expect(options()).toEqual(['gemini/3'])
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click())
    expect(select.textContent).toBe('gemini/3')
  })

  it('copies a complete configuration into an editable draft for a model the user must choose', async () => {
    modelOptions = ['gemini/3', 'channel-b/Claude-Sonnet', 'openai/gpt-5', 'claude-sonnet', 'provider/claude-sonnet']
    await renderSettings()
    const copy = button('usage_stats.pricing_settings_copy')
    expect(copy.getAttribute('aria-label')).toBe('usage_stats.pricing_settings_copy_title:{"model":"provider/claude-sonnet"}')
    await act(async () => copy.click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.textContent).toContain('usage_stats.pricing_settings_copy_title:{"model":"provider/claude-sonnet"}')
    const select = dialog.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')!
    expect(select.textContent).toBe('usage_stats.pricing_settings_select_model')
    expect(dialog.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')!.open).toBe(true)
    expect(dialog.querySelector<HTMLDetailsElement>('[data-pricing-branches]')!.open).toBe(true)

    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(0)
    expect(select.getAttribute('aria-invalid')).toBe('true')
    expect(toasts()).toMatchObject([{ kind: 'error', message: 'usage_stats.pricing_settings_error_model_required' }])
    expect(dialog.querySelector('[role="alert"]')).toBeNull()
    expect(document.getElementById(select.getAttribute('aria-describedby')!)?.textContent).toBe('usage_stats.pricing_settings_error_model_required')

    // 同一模型的其他渠道排在最前，已配置的来源不会出现。
    await act(async () => select.click())
    expect([...document.querySelectorAll('[role="option"]')].map((option) => option.textContent))
      .toEqual(['channel-b/Claude-Sonnet', 'claude-sonnet', 'gemini/3', 'openai/gpt-5'])
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click())
    await setInput(dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '3.5')
    // 追加的条件不能与复制来的条件互相改写。
    const added = { key: 'service_tier', value: 'priority', multiplier: 2 }
    await act(async () => button('usage_stats.pricing_settings_add_condition').click())
    for (const [field, value] of Object.entries(added)) {
      await setInput(dialog.querySelector<HTMLInputElement>(`[data-pricing-field="conditional_multipliers[2].${field}"]`)!, String(value))
    }
    await act(async () => button('common.save').click())

    expect(writes.map((write) => write.body)).toEqual([{
      ...existing, model: 'channel-b/Claude-Sonnet', base_prices: { ...existing.base_prices, input: 3.5 },
      conditional_multipliers: [...existing.conditional_multipliers, added],
      branches: [{ ...existing.branches[0], days: 'all' }],
    }])
    expect(configs[0]).toEqual(existing)
    expect(toasts()).toMatchObject([{ kind: 'success', message: 'usage_stats.pricing_settings_saved' }])
    expect(priceCount()?.textContent).toBe('2')
  })

  it('keeps hidden long prices when copying a flat configuration', async () => {
    configs[0] = { ...configs[0], cache_write_default_tier: null, base_prices: { ...existing.base_prices, cache_write_long: 6 },
      branches: [{ ...existing.branches[0], prices: { ...existing.branches[0].prices, cache_write_long: 5 } }] }
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_copy').click())
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')!, 'openai/gpt-5')
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.cache_write_default_tier).toBeNull()
    expect(writes[0].body?.base_prices.cache_write_long).toBe(6)
    expect(writes[0].body?.branches[0].prices.cache_write_long).toBe(5)
  })

  it('keeps the copied cache tier when the pricing style changes', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_copy').click())
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!, 'usage_stats.model_price_style_openai')
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.checked).toBe(true)
  })

  it('discards a cancelled copy and opens the next add blank', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_copy').click())
    await act(async () => button('common.cancel').click())
    expect(writes).toHaveLength(0)
    await act(async () => button('usage_stats.pricing_settings_add').click())
    expect(document.querySelector('[data-pricing-field="model"]')?.textContent).toBe('openai/gpt-5')
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')?.value).toBe('')
    expect(document.querySelector('[data-pricing-field="conditional_multipliers[0].key"]')).toBeNull()
  })

  it('disables copying when every model already has pricing', async () => {
    modelOptions = ['provider/claude-sonnet']
    await renderSettings()
    expect(button('usage_stats.pricing_settings_copy').disabled).toBe(true)
    expect(button('common.edit').disabled).toBe(false)
  })

  it('shows submitted validation only after save, focuses the field, and accepts explicit zero', async () => {
    vi.useFakeTimers()
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_add').click())
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const input = dialog.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!
    const form = dialog.querySelector('form')!
    expect(form.noValidate).toBe(true)
    expect(input.getAttribute('aria-invalid')).toBe('false')

    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(0)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    // 校验已聚焦错误字段后再触发弹窗初始聚焦，避免测试依赖机器调度速度。
    await act(async () => { vi.runOnlyPendingTimers() })
    expect(document.activeElement).toBe(input)
    expect(input.closest('[data-shake]')?.getAttribute('data-shake')).toBe('odd')

    for (const key of ['input', 'output', 'cache_read', 'cache_write']) {
      await setInput(dialog.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${key}"]`)!, '0')
    }
    expect(input.getAttribute('aria-invalid')).toBe('false')
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.base_prices).toEqual({ input: 0, output: 0, cache_read: 0, cache_write: 0 })
  })

  it.each([
    ['conditional_multipliers', 'conditional_multipliers[0].multiplier', 'conditional_multipliers[1].multiplier'],
    ['base_prices', 'base_prices.input', 'base_prices.output'],
  ])('maps a backend %s group error to relevant numeric fields instead of only a banner', async (groupPath, expectedField, anotherField) => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const details = document.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')!
    await act(async () => details.querySelector('summary')!.click())
    expect(details.open).toBe(false)
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => Response.json({
      code: 'invalid_pricing', message: 'Invalid field group',
      fields: [{ path: groupPath, code: 'invalid' }],
    }, { status: 400 }))
    await act(async () => button('common.save').click())
    const field = [...document.querySelectorAll<HTMLInputElement>('[data-pricing-field]')]
      .find((input) => input.dataset.pricingField === expectedField)!
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(document.querySelector<HTMLInputElement>(`[data-pricing-field="${anotherField}"]`)?.getAttribute('aria-invalid')).toBe('true')
    if (groupPath === 'conditional_multipliers') expect(details.open).toBe(true)
    expect(document.activeElement).toBe(field)
    expect(document.querySelector('[role="alert"]')).toBeNull()
  })

  it('collapses conditions without discarding their draft values', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    let details = document.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')!
    const value = details.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].value"]')!
    await setInput(value, 'new-free-text')
    await act(async () => details.querySelector('summary')!.click())
    expect(details.open).toBe(false)
    await act(async () => details.querySelector('summary')!.click())
    expect(details.open).toBe(true)
    expect(value.value).toBe('new-free-text')
    await act(async () => details.querySelector('summary')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    await act(async () => button('common.cancel').click())
    details = document.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')!
    expect(details.open).toBe(false)
    expect(details.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].value"]')?.value).toBe('new-free-text')
    expect(writes).toHaveLength(0)
  })

  it('previews only draft prices times the model multiplier and lists conditions separately', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const preview = document.querySelector<HTMLElement>('[data-pricing-preview]')!
    expect(preview).not.toBeNull()
    expect(preview.querySelector('[data-preview-plan="default"] [data-preview-price="input"]')?.textContent).toContain('$4.2')
    expect(preview.querySelector('[data-preview-plan="saved-branch"] [data-preview-price="input"]')?.textContent).toContain('$3.5')
    expect(preview.textContent).toContain('reasoning_effort = xhigh')
    expect(preview.textContent).toContain('×1.2')
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '4')
    expect(preview.querySelector('[data-preview-plan="default"] [data-preview-price="input"]')?.textContent).toContain('$5.6')
    expect(preview.querySelector('[data-preview-plan="saved-branch"] [data-preview-price="input"]')?.textContent).toContain('$3.5')
    expect(writes).toHaveLength(0)
  })

  it('shows an explicit zero multiplier as free and leaves incomplete prices unavailable in preview', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const multiplier = document.querySelector<HTMLInputElement>('[data-pricing-field="model_multiplier"]')!
    const defaultInput = document.querySelector<HTMLOutputElement>('[data-preview-plan="default"] [data-preview-price="input"]')!
    await setInput(multiplier, '0')
    expect(defaultInput.textContent).toBe('$0')
    await setInput(multiplier, '')
    expect(defaultInput.textContent).toBe('—')
    await setInput(multiplier, '1')
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '')
    expect(defaultInput.textContent).toBe('—')
  })

  it('closes the default cache write menu on outside clicks without reopening', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const trigger = document.querySelector<HTMLButtonElement>('[data-pricing-field="cache_write_default_tier"]')!
    const field = trigger.parentElement!.parentElement!
    await act(async () => trigger.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    // 原 label 的空白区域会先触发外部关闭，再转发一次按钮点击。
    await act(async () => field.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    await act(async () => field.click())
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(field.tagName).toBe('DIV')
    const labelIds = (trigger.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean)
    expect(labelIds.map((id) => document.getElementById(id)?.textContent)).toEqual([
      'usage_stats.pricing_settings_cache_write_default_tier',
      '5m',
    ])
    await act(async () => trigger.click())
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
  })

  it('supports option and keyboard selection without affecting Pricing Style', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const trigger = document.querySelector<HTMLButtonElement>('[data-pricing-field="cache_write_default_tier"]')!
    await selectOption(trigger, '1h')
    expect(trigger.textContent).toContain('1h')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    expect(trigger.getAttribute('aria-expanded')).toBe('true')
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(trigger.textContent).toContain('5m')
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    await act(async () => trigger.click())
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(trigger.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    const style = document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!
    await act(async () => style.click())
    expect(style.getAttribute('aria-expanded')).toBe('true')
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
    expect(style.getAttribute('aria-expanded')).toBe('false')
    await act(async () => style.click())
    await act(async () => style.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(style.getAttribute('aria-expanded')).toBe('false')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it.each(['edit', 'add'] as const)('labels tiered write inputs with style-specific duration badges and toggles cleanly when %s', async (mode) => {
    await renderSettings()
    await act(async () => button(mode === 'edit' ? 'common.edit' : 'usage_stats.pricing_settings_add').click())
    const topBar = document.querySelector<HTMLElement>('[data-pricing-top-bar]')!
    expect(topBar).not.toBeNull()
    const defaultHeading = document.querySelector<HTMLElement>(`.${pricingStyles.sectionHeading} h3`)!
    expect(defaultHeading.textContent).toBe('usage_stats.pricing_settings_default_prices')
    if (mode === 'edit') {
      expect(topBar.contains(defaultHeading)).toBe(true)
      expect(topBar.querySelector('[data-pricing-field="model"]')).toBeNull()
    } else {
      expect(topBar.contains(defaultHeading)).toBe(false)
      expect(topBar.querySelector('[data-pricing-field="model"]')).not.toBeNull()
    }
    const tierSwitch = topBar.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    expect(tierSwitch.type).toBe('checkbox')
    const tierLabel = tierSwitch.labels![0]
    expect(tierLabel.textContent).toBe('usage_stats.pricing_settings_tiered_cache_write')
    if (mode === 'add') {
      expect(tierSwitch.checked).toBe(false)
      await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!, 'usage_stats.model_price_style_claude')
      expect(tierSwitch.checked).toBe(true)
    } else {
      expect(tierSwitch.checked).toBe(true)
    }

    for (const [path, duration] of [['base_prices.cache_write', '5m'], ['base_prices.cache_write_long', '1h']]) {
      const input = document.querySelector<HTMLInputElement>(`[data-pricing-field="${path}"]`)!
      const label = input.labels![0]
      const heading = label.querySelector<HTMLElement>(`.${pricingStyles.priceFieldHeading}`)!
      expect(label.htmlFor).toBe(input.id)
      expect(heading.children[0].textContent).toBe('usage_stats.pricing_settings_cache_write')
      expect(heading.querySelector(`.${pricingStyles.priceDurationBadge}`)?.textContent).toBe(duration)
      expect(heading.textContent).toContain(duration)
    }
    const defaultField = document.querySelector<HTMLElement>('[data-pricing-field="cache_write_default_tier"]')!
    expect(defaultField.closest(`.${pricingStyles.field}`)?.querySelector(`.${pricingStyles.priceDurationBadge}`)).toBeNull()

    if (mode === 'edit') {
      // 编辑模式下切换为 OpenAI 保持分层开关开启，仅实时切换徽标与默认档位文案为 30m / 12h。
      await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!, 'usage_stats.model_price_style_openai')
      expect(tierSwitch.checked).toBe(true)
      for (const [path, duration] of [['base_prices.cache_write', '30m'], ['base_prices.cache_write_long', '12h']]) {
        const heading = document.querySelector<HTMLInputElement>(`[data-pricing-field="${path}"]`)!.labels![0]
          .querySelector<HTMLElement>(`.${pricingStyles.priceFieldHeading}`)!
        expect(heading.querySelector(`.${pricingStyles.priceDurationBadge}`)?.textContent).toBe(duration)
      }
      expect(document.querySelector<HTMLButtonElement>('[data-pricing-field="cache_write_default_tier"]')?.textContent).toBe('30m')
      await act(async () => tierSwitch.click())
    } else {
      // 新建且未手动拨动开关时，切回 OpenAI 自动关闭分层。
      await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!, 'usage_stats.model_price_style_openai')
    }

    expect(tierSwitch.checked).toBe(false)
    const write = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write"]')!
    expect(write.labels?.[0]?.textContent).toBe('usage_stats.pricing_settings_cache_write')
    expect(write.labels?.[0]?.querySelector(`.${pricingStyles.priceDurationBadge}`)).toBeNull()
    expect(write.hasAttribute('aria-labelledby')).toBe(false)
    expect(document.querySelector('[data-pricing-field="base_prices.cache_write_long"]')).toBeNull()
    await act(async () => tierLabel.click())
    expect(tierSwitch.checked).toBe(true)
  })

  it('stops auto-following style once the user manually toggles the tiered switch in add mode', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_add').click())
    const style = document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    expect(tierSwitch.checked).toBe(false)
    // 手动在 OpenAI 下打开开关，显示 30m / 12h，再切 Claude / OpenAI 不再改变开关状态。
    await act(async () => tierSwitch.click())
    expect(tierSwitch.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write"]')?.labels?.[0]?.textContent).toContain('30m')
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')?.labels?.[0]?.textContent).toContain('12h')
    await selectOption(style, 'usage_stats.model_price_style_claude')
    expect(tierSwitch.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write"]')?.labels?.[0]?.textContent).toContain('5m')
    await selectOption(style, 'usage_stats.model_price_style_openai')
    expect(tierSwitch.checked).toBe(true)
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write"]')?.labels?.[0]?.textContent).toContain('30m')
    // 手动关闭后再切 Claude，开关仍保持关闭。
    await act(async () => tierSwitch.click())
    expect(tierSwitch.checked).toBe(false)
    await selectOption(style, 'usage_stats.model_price_style_claude')
    expect(tierSwitch.checked).toBe(false)
  })

  it('labels branch write prices with 5m/1h for Claude and 30m/12h for OpenAI when tiered is enabled', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    // 已保存分支卡片始终维持 4 列，开启分层时第 4 项合并显示 $短档 / $长档。
    const branchRates = document.querySelector(`.${pricingStyles.branchRates}`)!
    expect(branchRates.children).toHaveLength(4)
    expect(branchRates.children[3].querySelector('strong')?.textContent).toBe('$3 / —')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    for (const [path, duration] of [['prices.cache_write', '5m'], ['prices.cache_write_long', '1h']]) {
      const input = document.querySelector<HTMLInputElement>(`[data-pricing-field="${path}"]`)!
      const label = input.labels![0]
      const heading = label.querySelector<HTMLElement>(`.${pricingStyles.priceFieldHeading}`)!
      expect(label.htmlFor).toBe(input.id)
      expect(heading.children[0].textContent).toBe('usage_stats.pricing_settings_cache_write')
      expect(heading.querySelector(`.${pricingStyles.priceDurationBadge}`)?.textContent).toBe(duration)
    }
    expect(document.querySelector('[data-pricing-field="cache_write_default_tier"]')).toBeNull()
    await act(async () => button('common.cancel').click())
    // 切换为 OpenAI 并保持分层开启，分支编辑器展示 30m / 12h 徽标。
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!, 'usage_stats.model_price_style_openai')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    for (const [path, duration] of [['prices.cache_write', '30m'], ['prices.cache_write_long', '12h']]) {
      const heading = document.querySelector<HTMLInputElement>(`[data-pricing-field="${path}"]`)!.labels![0]
        .querySelector<HTMLElement>(`.${pricingStyles.priceFieldHeading}`)!
      expect(heading.querySelector(`.${pricingStyles.priceDurationBadge}`)?.textContent).toBe(duration)
    }
  })

  it.each(['edit', 'add'] as const)('groups tiered base fields 3+3 when enabled and 4-column when disabled (%s)', async (mode) => {
    await renderSettings()
    await act(async () => button(mode === 'edit' ? 'common.edit' : 'usage_stats.pricing_settings_add').click())
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    if (mode === 'add') await act(async () => tierSwitch.click())
    const first = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!
    const card = first.closest<HTMLElement>('[data-pricing-default-card]')!
    expect(card).not.toBeNull()
    const grid = first.closest<HTMLElement>(`.${pricingStyles.priceGrid}`)!
    const multiplierRow = card.querySelector<HTMLElement>(`.${pricingStyles.multiplierRow}`)!
    expect(multiplierRow).not.toBeNull()
    const fields = [...grid.children].map((child) => child.querySelector<HTMLElement>('[data-pricing-field]')?.dataset.pricingField)
    expect(fields).toEqual(['base_prices.input', 'base_prices.output', 'base_prices.cache_read',
      'base_prices.cache_write', 'base_prices.cache_write_long', 'cache_write_default_tier'])
    expect(grid.classList.contains(pricingStyles.tieredPriceGrid)).toBe(true)
    expect(multiplierRow.classList.contains(pricingStyles.tieredMultiplierRow)).toBe(true)
    await act(async () => tierSwitch.click())
    expect(grid.classList.contains(pricingStyles.tieredPriceGrid)).toBe(false)
    expect(multiplierRow.classList.contains(pricingStyles.tieredMultiplierRow)).toBe(false)
    expect([...grid.children].map((child) => child.querySelector<HTMLElement>('[data-pricing-field]')?.dataset.pricingField))
      .toEqual(['base_prices.input', 'base_prices.output', 'base_prices.cache_read', 'base_prices.cache_write'])
  })

  it('groups five tiered branch prices without adding a branch default selection', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    const input = document.querySelector<HTMLInputElement>('[data-pricing-field="prices.input"]')!
    const grid = input.closest<HTMLElement>(`.${pricingStyles.branchPriceGrid}`)!
    expect(grid.classList.contains(pricingStyles.tieredBranchPriceGrid)).toBe(true)
    expect([...grid.children].map((child) => child.querySelector<HTMLElement>('[data-pricing-field]')?.dataset.pricingField))
      .toEqual(['prices.input', 'prices.output', 'prices.cache_read', 'prices.cache_write', 'prices.cache_write_long'])
    expect(document.querySelector('[data-pricing-field="cache_write_default_tier"]')).toBeNull()
  })

  it('keeps the branch editor on four prices when tiered cache write is disabled', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    // 关闭分层后，分支卡片第 4 项恢复单值显示。
    const branchRates = document.querySelector(`.${pricingStyles.branchRates}`)!
    expect(branchRates.children).toHaveLength(4)
    expect(branchRates.children[3].querySelector('strong')?.textContent).toBe('$3')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    const input = document.querySelector<HTMLInputElement>('[data-pricing-field="prices.input"]')!
    const grid = input.closest<HTMLElement>(`.${pricingStyles.branchPriceGrid}`)!
    expect(grid.classList.contains(pricingStyles.tieredBranchPriceGrid)).toBe(false)
    expect([...grid.children].map((child) => child.querySelector<HTMLElement>('[data-pricing-field]')?.dataset.pricingField))
      .toEqual(['prices.input', 'prices.output', 'prices.cache_read', 'prices.cache_write'])
    const write = document.querySelector<HTMLInputElement>('[data-pricing-field="prices.cache_write"]')!
    expect(write.labels?.[0]?.textContent).toBe('usage_stats.pricing_settings_cache_write')
    expect(write.labels?.[0]?.querySelector(`.${pricingStyles.priceDurationBadge}`)).toBeNull()
    expect(write.hasAttribute('aria-labelledby')).toBe(false)
    expect(document.querySelector('[data-pricing-field="cache_write_default_tier"]')).toBeNull()
  })

  it('edits tiered short and long prices, default tier, and branch prices for Claude and OpenAI', async () => {
    configs[0].base_prices.cache_write_long = null
    configs[0].cache_write_default_tier = 'short'
    configs[0].branches[0].prices.cache_write_long = null
    await renderSettings()
    await act(async () => button('common.edit').click())
    expect(document.querySelector('[data-preview-plan="default"]')?.textContent).toContain('5m')
    const longInput = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!
    expect(longInput.value).toBe('')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="cache_write_default_tier"]')!, '1h')
    await setInput(longInput, '0')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    const branchLong = document.querySelector<HTMLInputElement>('[data-pricing-field="prices.cache_write_long"]')!
    expect(branchLong.value).toBe('')
    await setInput(branchLong, '7')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector(`.${pricingStyles.branchRates}`)?.children[3].querySelector('strong')?.textContent).toBe('$3 / $7')
    const preview = document.querySelector<HTMLElement>('[data-preview-plan="saved-branch"] [data-preview-price="cache_write_long"]')!
    expect(preview.textContent).toBe('$9.8')
    await act(async () => button('common.save').click())
    expect(writes[0].body?.base_prices.cache_write_long).toBe(0)
    expect(writes[0].body?.cache_write_default_tier).toBe('long')
    expect(writes[0].body?.branches[0].prices.cache_write_long).toBe(7)
    // 重新打开后切换 OpenAI 风格并保存，仍保留分层开启与 12h 默认档位。
    await act(async () => button('common.edit').click())
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')?.value).toBe('0')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!, 'usage_stats.model_price_style_openai')
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')?.value).toBe('0')
    expect(document.querySelector<HTMLButtonElement>('[data-pricing-field="cache_write_default_tier"]')?.textContent).toBe('12h')
    await act(async () => button('common.save').click())
    expect(writes[1].body?.pricing_style).toBe('openai')
    expect(writes[1].body?.cache_write_default_tier).toBe('long')
    expect(writes[1].body?.base_prices.cache_write_long).toBe(0)
  })

  it.each([
    ['clear', '', null],
    ['zero', '0', 0],
  ] as const)('keeps an explicit long %s when disabling tiered cache and reopening', async (_name, input, expected) => {
    configs[0].base_prices.cache_write_long = 6
    await renderSettings()
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, input)
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.cache_write_default_tier).toBeNull()
    expect(writes[0].body?.base_prices.cache_write_long).toBe(expected)
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')?.value).toBe(input)
  })

  it('omits an untouched long price after disabling tiered cache so the stored value is preserved', async () => {
    configs[0].base_prices.cache_write_long = 6
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.pricing_style).toBe('claude')
    expect(writes[0].body?.cache_write_default_tier).toBeNull()
    expect(writes[0].body?.base_prices).not.toHaveProperty('cache_write_long')
  })

  it.each(['add', 'edit'] as const)('omits an invalid hidden long draft when saving an %s model with tiered disabled', async (mode) => {
    configs[0].base_prices.cache_write_long = 6
    await renderSettings()
    await act(async () => button(mode === 'add' ? 'usage_stats.pricing_settings_add' : 'common.edit').click())
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    if (mode === 'add') {
      for (const key of ['input', 'output', 'cache_read', 'cache_write']) {
        await setInput(document.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${key}"]`)!, '1')
      }
      await act(async () => tierSwitch.click())
    }
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, '-1')
    await act(async () => tierSwitch.click())
    expect(document.querySelector('[data-pricing-field="base_prices.cache_write_long"]')).toBeNull()
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.cache_write_default_tier).toBeNull()
    expect(writes[0].body?.base_prices).not.toHaveProperty('cache_write_long')
  })

  it.each(['add', 'edit'] as const)('restores and focuses an invalid long draft after an %s model re-enables tiered cache', async (mode) => {
    configs[0].base_prices.cache_write_long = 6
    await renderSettings()
    await act(async () => button(mode === 'add' ? 'usage_stats.pricing_settings_add' : 'common.edit').click())
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    if (mode === 'add') {
      for (const key of ['input', 'output', 'cache_read', 'cache_write']) {
        await setInput(document.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${key}"]`)!, '1')
      }
      await act(async () => tierSwitch.click())
    }
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, '-1')
    await act(async () => tierSwitch.click())
    await act(async () => tierSwitch.click())
    const longInput = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!
    expect(longInput.value).toBe('-1')
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(0)
    expect(longInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(longInput.getAttribute('aria-describedby')!)?.textContent).toBe('usage_stats.pricing_settings_error_invalid')
    expect(document.activeElement).toBe(longInput)
    await setInput(longInput, '')
    await act(async () => button('common.save').click())
    expect(writes[0].body?.base_prices.cache_write_long).toBeNull()
  })

  it('focuses a visible required field rather than an invalid hidden long draft', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_add').click())
    for (const key of ['input', 'cache_read', 'cache_write']) {
      await setInput(document.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${key}"]`)!, '1')
    }
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    await act(async () => tierSwitch.click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, '-1')
    await act(async () => tierSwitch.click())
    await act(async () => button('common.save').click())
    const output = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.output"]')!
    expect(output.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(output)
    expect(writes).toHaveLength(0)
    await setInput(output, '1')
    await act(async () => button('common.save').click())
    expect(writes[0].body?.base_prices).not.toHaveProperty('cache_write_long')
  })

  it('allows a blank tiered long price and rejects a negative one', async () => {
    configs[0].base_prices.cache_write_long = null
    await renderSettings()
    await act(async () => button('common.edit').click())
    const longInput = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!
    await setInput(longInput, '-1')
    await act(async () => button('common.save').click())
    expect(longInput.getAttribute('aria-invalid')).toBe('true')
    expect(writes).toHaveLength(0)
    await setInput(longInput, '')
    await act(async () => button('common.save').click())
    expect(writes[0].body?.base_prices.cache_write_long).toBeNull()
  })

  it.each([
    ['invalid', '-1', undefined], ['zero', '0', 0], ['empty', '', null], ['positive', '6.25', 6.25],
  ] as const)('saves a flat model with a new branch inherited from a %s long draft', async (_name, raw, expected) => {
    configs[0].base_prices.cache_write_long = 6
    configs[0].branches = []
    await renderSettings()
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, raw)
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    await openDetails('[data-pricing-branches]')
    await act(async () => button('usage_stats.pricing_settings_add_branch').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="name"]')!, 'Weekday')
    await act(async () => button('usage_stats.pricing_settings_days_weekday').click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.cache_write_default_tier).toBeNull()
    const prices = writes[0].body!.branches[0].prices
    if (expected === undefined) {
      expect(prices).not.toHaveProperty('cache_write_long')
      expect(writes[0].body!.base_prices).not.toHaveProperty('cache_write_long')
    } else {
      expect(prices.cache_write_long).toBe(expected)
      expect(writes[0].body!.base_prices.cache_write_long).toBe(expected)
    }
  })

  it('re-edits and copies a flat branch with an inherited invalid hidden long draft', async () => {
    configs[0].base_prices.cache_write_long = 6
    configs[0].branches = []
    await renderSettings()
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, '-1')
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    await openDetails('[data-pricing-branches]')
    await act(async () => button('usage_stats.pricing_settings_add_branch').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="name"]')!, 'Weekday')
    await act(async () => button('usage_stats.pricing_settings_days_weekday').click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="copy"]')!.click())
    await act(async () => button('usage_stats.pricing_settings_days_weekend').click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body!.branches).toHaveLength(2)
    for (const branch of writes[0].body!.branches) expect(branch.prices).not.toHaveProperty('cache_write_long')
  })

  it('restores the parent and branch invalid drafts for tiered validation after flat branch editing', async () => {
    configs[0].base_prices.cache_write_long = 6
    configs[0].branches = []
    await renderSettings()
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, '-1')
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    await openDetails('[data-pricing-branches]')
    await act(async () => button('usage_stats.pricing_settings_add_branch').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="name"]')!, 'Weekday')
    await act(async () => button('usage_stats.pricing_settings_days_weekday').click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    const longInput = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!
    expect(longInput.value).toBe('-1')
    await act(async () => button('common.save').click())
    expect(longInput.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(longInput)
    expect(writes).toHaveLength(0)
    await setInput(longInput, '6')
    await act(async () => button('common.save').click())
    const branchLong = document.querySelector<HTMLInputElement>('[data-pricing-field="prices.cache_write_long"]')!
    expect(branchLong.value).toBe('-1')
    expect(branchLong.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(branchLong)
    await setInput(branchLong, '7')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body!.base_prices.cache_write_long).toBe(6)
    expect(writes[0].body!.branches[0].prices.cache_write_long).toBe(7)
  })

  it.each([6, null, 0])('keeps existing branch long=%s during flat edit and copy', async (value) => {
    configs[0].base_prices.cache_write_long = 6
    configs[0].branches[0].prices.cache_write_long = value
    await renderSettings()
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.cache_write_long"]')!, '-1')
    await act(async () => document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!.click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="copy"]')!.click())
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="context.type"]')!, 'usage_stats.pricing_settings_context_lte')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body!.branches).toHaveLength(2)
    for (const branch of writes[0].body!.branches) expect(branch.prices.cache_write_long).toBe(value)
  })

  it('keeps a branch subdraft isolated until saved, and rejects a copied overlapping branch', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="name"]')!, 'Unsaved name')
    await act(async () => button('common.cancel').click())
    expect(document.body.textContent).toContain('Long context')
    expect(document.body.textContent).not.toContain('Unsaved name')

    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="copy"]')!.click())
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="prices.input"]')?.value).toBe('2.5')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="context.threshold"]')?.getAttribute('aria-invalid')).toBe('true')
    expect(writes).toHaveLength(0)
    const contextSelect = document.querySelector<HTMLButtonElement>('[data-pricing-field="context.type"]')!
    await selectOption(contextSelect, 'usage_stats.pricing_settings_context_lte')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    expect(writes).toHaveLength(0)
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.branches).toHaveLength(2)
    expect(writes[0].body?.branches[0]).toEqual({ ...existing.branches[0], days: 'all' })
    expect(writes[0].body?.branches[1].id).not.toBe(existing.branches[0].id)
    expect(writes[0].body?.branches[1].context).toEqual({ type: 'lte', threshold: 200_000 })
  })

  it('edits and copies applicable days, rejects a cross-midnight weekday window, and saves both branches', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    await act(async () => button('usage_stats.pricing_settings_days_weekday').click())
    expect(button('usage_stats.pricing_settings_days_weekday').getAttribute('aria-pressed')).toBe('true')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="period.type"]')!, 'usage_stats.pricing_settings_period_window')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="period.start"]')!, '20')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="period.end"]')!, '08')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(toasts()).toMatchObject([{ kind: 'error', message: 'usage_stats.pricing_settings_error_cross_day' }])
    expect(document.querySelector('[data-pricing-branch-editor]')).not.toBeNull()
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="period.end"]')!, '22')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="copy"]')!.click())
    expect(button('usage_stats.pricing_settings_days_weekday').getAttribute('aria-pressed')).toBe('true')
    await act(async () => button('usage_stats.pricing_settings_days_weekend').click())
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.branches.map((branch) => branch.days)).toEqual(['weekday', 'weekend'])
  })

  it('adds a range and overnight branch with four independent prices in the same model save', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => button('usage_stats.pricing_settings_add_branch').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="name"]')!, 'Short night')
    for (const [path, value] of [['context.type', 'range'], ['period.type', 'window']]) {
      const select = document.querySelector<HTMLButtonElement>(`[data-pricing-field="${path}"]`)!
    await selectOption(select, `usage_stats.pricing_settings_${path.startsWith('context') ? 'context' : 'period'}_${value}`)
    }
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="context.min"]')!, '0')
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="context.max"]')!, '200000')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="period.start"]')!, '20')
    await selectOption(document.querySelector<HTMLButtonElement>('[data-pricing-field="period.end"]')!, '08')
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="prices.input"]')!, '0')
    await act(async () => button('usage_stats.pricing_settings_save_branch').click())
    expect(document.querySelector('[data-pricing-branch-editor]')).toBeNull()
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.branches[1]).toMatchObject({
      name: 'Short night', context: { type: 'range', min: 0, max: 200_000 },
      period: { type: 'window', start: '20:00', end: '08:00' },
      prices: { input: 0, output: 15, cache_read: 0.3, cache_write: 3.75 },
    })
  })

  it.each([
    ['branches[0].prices.input', false],
    ['branches[0].prices', true],
  ])('opens the affected branch when the complete save receives %s', async (path, group) => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => Response.json({
      code: 'invalid_pricing', message: 'Invalid branch price',
      fields: [{ path, code: 'invalid' }],
    }, { status: 400 }))
    await act(async () => button('common.save').click())
    const field = document.querySelector<HTMLInputElement>('[data-pricing-field="prices.input"]')!
    expect(field).not.toBeNull()
    expect(field.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(field)
    expect(document.querySelector<HTMLInputElement>('[data-pricing-field="prices.output"]')?.getAttribute('aria-invalid')).toBe(group ? 'true' : 'false')
    expect(writes).toHaveLength(0)
  })

  it('keeps a saved branch when model edits are cancelled, and deletes it only with the model save', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="delete"]')!.click())
    expect(document.querySelector('[data-pricing-branch-id="saved-branch"]')).toBeNull()
    expect(writes).toHaveLength(0)
    await act(async () => button('common.cancel').click())

    await act(async () => button('common.edit').click())
    expect(document.querySelector('[data-pricing-branch-id="saved-branch"]')).not.toBeNull()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="delete"]')!.click())
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(writes[0].body?.branches).toEqual([])
  })

  it('initializes desktop preview from mounted form width and preserves manual collapse through branch editing', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'clientWidth', 'get').mockReturnValue(1100)
    await renderSettings()
    await act(async () => button('common.edit').click())
    const preview = document.querySelector<HTMLDetailsElement>('[data-pricing-preview]')!
    expect(preview.open).toBe(true)
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-branches]')?.open).toBe(true)
    await act(async () => preview.querySelector('summary')!.click())
    expect(preview.open).toBe(false)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-branch-action="edit"]')!.click())
    await act(async () => button('common.cancel').click())
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-preview]')?.open).toBe(false)
  })

  it('collapses empty advanced sections by default, expands populated ones, uses secondary add buttons, and auto-expands invalid conditions', async () => {
    vi.spyOn(HTMLFormElement.prototype, 'clientWidth', 'get').mockReturnValue(1100)
    const pricingRef = createRef<PricingSettingsHandle>()
    await act(async () => root.render(<PricingSettings ref={pricingRef} />))
    // 有分支且有条件倍率的模型默认展开两块高级区域，并仅保留 Save 为唯一 primary 按钮。
    await act(async () => button('common.edit').click())
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-branches]')?.open).toBe(true)
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')?.open).toBe(true)
    const addBranch = button('usage_stats.pricing_settings_add_branch')
    const addCondition = button('usage_stats.pricing_settings_add_condition')
    expect(addBranch.classList.contains('btn-secondary')).toBe(true)
    expect(addBranch.classList.contains('btn-primary')).toBe(false)
    expect(addCondition.classList.contains('btn-secondary')).toBe(true)
    expect(addCondition.classList.contains('btn-primary')).toBe(false)
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const primaryButtons = [...dialog.querySelectorAll<HTMLButtonElement>('button.btn-primary')]
    expect(primaryButtons.map((item) => item.textContent?.trim())).toEqual(['common.save'])
    await act(async () => button('common.cancel').click())

    // 新增模式即使在宽屏桌面下也默认折叠空分支与空条件，仅展开右侧预览。
    await act(async () => button('usage_stats.pricing_settings_add').click())
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-preview]')?.open).toBe(true)
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-branches]')?.open).toBe(false)
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')?.open).toBe(false)
    for (const key of ['input', 'output', 'cache_read', 'cache_write']) {
      await setInput(document.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${key}"]`)!, '1')
    }
    // 展开条件后添加一条空白规则再收起，点击保存时自动展开并聚焦首个缺失字段。
    const conditions = await openDetails('[data-pricing-conditions]')
    await act(async () => button('usage_stats.pricing_settings_add_condition').click())
    await act(async () => conditions.querySelector('summary')!.click())
    expect(conditions.open).toBe(false)
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(0)
    expect(conditions.open).toBe(true)
    const firstKey = document.querySelector<HTMLInputElement>('[data-pricing-field="conditional_multipliers[0].key"]')!
    expect(firstKey.getAttribute('aria-invalid')).toBe('true')
    expect(document.activeElement).toBe(firstKey)
    await act(async () => button('common.cancel').click())

    // 编辑无分支/无条件的已有模型时同样默认折叠。
    configs[0].branches = []
    configs[0].conditional_multipliers = []
    await act(async () => pricingRef.current!.refresh())
    await act(async () => button('common.edit').click())
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-branches]')?.open).toBe(false)
    expect(document.querySelector<HTMLDetailsElement>('[data-pricing-conditions]')?.open).toBe(false)
  })

  it('marks changed model drafts as unsaved and clears the badge when reverted', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const title = () => document.querySelector('[role="dialog"]')!.textContent
    expect(title()).not.toContain('usage_stats.pricing_settings_unsaved')
    const price = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!
    const original = price.value
    await setInput(price, '99')
    expect(title()).toContain('usage_stats.pricing_settings_unsaved')
    await setInput(price, original)
    expect(title()).not.toContain('usage_stats.pricing_settings_unsaved')
  })

  it('does not append a completed recalculation notice to the model list', async () => {
    currentTask = { ...runningTask, status: 'completed', stage: 'finalizing', processed_count: 8 }
    await renderSettings()
    expect(document.querySelector('section[aria-label="usage_stats.model_price_settings_title"] > p[role="status"]')).toBeNull()
    expect(document.body.textContent).not.toContain('usage_stats.pricing_recalculation_view_progress')
  })

  it('recovers via toolbar refresh without claiming no saved prices when the first load fails', async () => {
    failReads = true
    const respond = vi.mocked(globalThis.fetch).getMockImplementation()!
    vi.mocked(globalThis.fetch).mockImplementation(async (input, init) => (
      failReads && String(input).includes('/recalculations/current') ? Response.json({}, { status: 500 }) : respond(input, init)
    ))
    const ref = createRef<PricingSettingsHandle>()
    await act(async () => root.render(<PricingSettings ref={ref} />))
    expect(container.querySelector('[data-load-failure]')?.textContent).toBe('usage_stats.pricing_settings_load_failed')
    expect(container.querySelector('h2')?.parentElement?.textContent).toBe('usage_stats.model_price_settings_title')
    expect(container.textContent).not.toContain('common.retry')
    expect(container.textContent).not.toContain('usage_stats.pricing_recalculation_connection_lost')
    expect(container.textContent).not.toContain('usage_stats.model_price_empty')
    expect(container.textContent).not.toContain('raw upstream text')

    failReads = false
    await act(async () => ref.current!.refresh())
    expect(container.querySelector('[data-load-failure]')).toBeNull()
    expect(container.querySelector('h2')?.parentElement?.textContent).toBe('usage_stats.model_price_settings_title1')
    expect(container.querySelectorAll('article')).toHaveLength(1)
    expect(button('common.edit').disabled).toBe(false)
  })

  it('keeps the editor draft while reporting a rejected save once at the top', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    const input = document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!
    await setInput(input, '4')
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => Response.json({ message: 'raw upstream error' }, { status: 500 }))
    await act(async () => button('common.save').click())
    expect(toasts()).toMatchObject([{ kind: 'error', message: 'usage_stats.pricing_settings_save_failed' }])
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
    expect(document.body.textContent).not.toContain('raw upstream error')
    expect(input.isConnected).toBe(true)
    expect(input.value).toBe('4')
    await act(async () => button('common.save').click())
    expect(toasts()).toMatchObject([{ kind: 'success', message: 'usage_stats.pricing_settings_saved' }])
    expect(writes).toHaveLength(1)
  })

  it('separates a saved change from a list that could not be reloaded', async () => {
    await act(async () => root.render(<PricingSettings />))
    await act(async () => button('common.edit').click())
    await setInput(document.querySelector<HTMLInputElement>('[data-pricing-field="base_prices.input"]')!, '4')
    failReads = true
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(1)
    expect(toasts()).toMatchObject([{ kind: 'warning' }])
    expect(container.textContent).toContain('provider/claude-sonnet')

    failReads = false
    await act(async () => toasts()[0].action!.onClick())
    expect(writes).toHaveLength(1)
    expect(container.querySelector('article')?.textContent).toContain('$4')
  })

  it('requires confirmation before deleting configuration and keeps the model query intact', async () => {
    await renderSettings()
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="common.delete provider/claude-sonnet"]')!.click())
    expect(writes).toHaveLength(0)
    const confirmation = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(confirmation.textContent).toContain('provider/claude-sonnet')
    await act(async () => confirmation.querySelector<HTMLButtonElement>('button')!.click())
    expect(writes).toHaveLength(0)
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="common.delete provider/claude-sonnet"]')!.click())
    const confirm = [...document.querySelectorAll<HTMLElement>('[role="dialog"] button')]
      .find((candidate) => candidate.textContent?.trim() === 'common.delete') as HTMLButtonElement
    await act(async () => confirm.click())
    expect(writes).toHaveLength(1)
    expect(writes[0].method).toBe('DELETE')
    expect(writes[0].url.pathname).toBe('/api/v1/pricing/models')
    expect(writes[0].url.searchParams.get('model')).toBe('provider/claude-sonnet')
    expect(document.body.textContent).toContain('usage_stats.model_price_empty')
    expect(priceCount()?.textContent).toBe('0')
  })

  it('retries only the read if the pricing list fails after deletion', async () => {
    await renderSettings()
    await act(async () => document.querySelector<HTMLButtonElement>('[aria-label="common.delete provider/claude-sonnet"]')!.click())
    failReads = true
    await act(async () => button('common.delete').click())
    expect(toasts()).toMatchObject([{ kind: 'warning', message: 'Deleted. Refresh failed' }])
    failReads = false
    await act(async () => toasts()[0].action!.onClick())
    expect(writes.map(item => item.method)).toEqual(['DELETE'])
    expect(priceCount()?.textContent).toBe('0')
  })

  it('keeps the all-model recalculation entry available after every price configuration is deleted', async () => {
    configs = []
    await renderSettings()
    expect(priceCount()?.textContent).toBe('0')
    const recalculate = button('usage_stats.pricing_recalculation_title')
    expect(recalculate.disabled).toBe(false)
  })

  it('locks every configuration write while the server reports a running recalculation', async () => {
    currentTask = runningTask
    await renderSettings()
    expect(button('usage_stats.pricing_settings_add').disabled).toBe(true)
    expect(button('usage_stats.pricing_settings_sync_title').disabled).toBe(true)
    expect(container.textContent).not.toContain('usage_stats.pricing_recalculation_title')
    expect(button('common.edit').disabled).toBe(true)
    expect(button('usage_stats.pricing_settings_copy').disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('[aria-label="common.delete provider/claude-sonnet"]')!.disabled).toBe(true)
    expect(document.body.textContent).toContain('50%')
    const progress = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find(item => item.textContent?.includes('usage_stats.pricing_recalculation_view_progress'))!
    expect(progress.disabled).toBe(false)
    expect(progress.textContent).toContain('50%')
    expect(writes).toHaveLength(0)
  })

  it('refreshes the current task when a concurrent editor save receives pricing_busy', async () => {
    await renderSettings()
    await act(async () => button('common.edit').click())
    currentTask = runningTask
    vi.mocked(globalThis.fetch).mockImplementationOnce(async () => Response.json({ code: 'pricing_busy', message: 'Recalculation running' }, { status: 409 }))
    await act(async () => button('common.save').click())
    expect(writes).toHaveLength(0)
    expect(button('usage_stats.pricing_settings_add').disabled).toBe(true)
    expect(document.body.textContent).toContain('usage_stats.pricing_recalculation_view_progress')
    const dialog = document.querySelector('[role="dialog"]')!
    expect(dialog.textContent).not.toContain('notification.costs_updating')
    expect(dialog.textContent).not.toContain('Recalculation running')
    expect(toasts()).toMatchObject([{ kind: 'info', message: 'notification.costs_updating' }])
  })

  it('rereads the visible price list and retires outer quota responses only after the observed task settles', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    currentTask = runningTask
    const onRecalculationSettled = vi.fn()
    await renderSettings({ onRecalculationSettled })
    const modelReads = () => vi.mocked(globalThis.fetch).mock.calls
      .filter(([input]) => new URL(String(input), 'http://localhost').pathname.endsWith('/pricing/models')).length
    expect(modelReads()).toBe(1)
    currentTask = { ...runningTask, status: 'completed', stage: 'finalizing', processed_count: 8 }
    await act(async () => vi.advanceTimersByTimeAsync(2000))
    expect(modelReads()).toBe(2)
    expect(onRecalculationSettled).toHaveBeenCalledTimes(1)
    expect(onRecalculationSettled).toHaveBeenCalledWith(currentTask)
  })

  it('associates pricing selects via FormField without label wraps or reopen-on-label-click regressions', async () => {
    await renderSettings()
    await act(async () => button('usage_stats.pricing_settings_add').click())

    const modelTrigger = document.querySelector<HTMLButtonElement>('[data-pricing-field="model"]')!
    const styleTrigger = document.querySelector<HTMLButtonElement>('[data-pricing-field="pricing_style"]')!
    for (const [trigger, expectedLabel] of [
      [modelTrigger, 'usage_stats.pricing_settings_model'],
      [styleTrigger, 'usage_stats.model_price_style'],
    ] as const) {
      expect(trigger.closest('label')).toBeNull()
      const [labelId, valueId] = (trigger.getAttribute('aria-labelledby') ?? '').split(' ')
      expect(labelId).toBeTruthy()
      const labelEl = document.getElementById(labelId)!
      expect(labelEl.textContent).toBe(expectedLabel)
      expect(document.getElementById(valueId)?.textContent).toBe(trigger.textContent)
      expect(labelEl.tagName).not.toBe('LABEL')

      await act(async () => trigger.click())
      expect(document.querySelector('[role="listbox"]')).not.toBeNull()
      await act(async () => {
        labelEl.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
        labelEl.click()
      })
      expect(document.querySelector('[role="listbox"]')).toBeNull()
    }

    await act(async () => button('usage_stats.pricing_settings_add_branch').click())
    const periodType = document.querySelector<HTMLButtonElement>('[data-pricing-field="period.type"]')!
    expect(periodType.closest('label')).toBeNull()
    await selectOption(periodType, 'usage_stats.pricing_settings_period_window')

    const startHour = document.querySelector<HTMLButtonElement>('[data-pricing-field="period.start"]')!
    const startMinute = document.querySelector<HTMLButtonElement>('[data-pricing-minute="period.start"]')!
    expect(startHour.closest('label')).toBeNull()
    expect(startMinute.closest('label')).toBeNull()
    const timeGroup = startHour.closest<HTMLElement>('[role="group"]')!
    expect(timeGroup).not.toBeNull()
    const groupLabel = document.getElementById(timeGroup.getAttribute('aria-labelledby')!)!
    expect(groupLabel.textContent).toBe('usage_stats.pricing_settings_branch_start')
    expect(startHour.getAttribute('aria-label')).toBe('usage_stats.pricing_settings_branch_start · HH')
    expect(startMinute.getAttribute('aria-label')).toBe('usage_stats.pricing_settings_branch_start · mm')

    await act(async () => startHour.click())
    expect(document.querySelector('[role="listbox"]')).not.toBeNull()
    await act(async () => {
      groupLabel.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
      groupLabel.click()
    })
    expect(document.querySelector('[role="listbox"]')).toBeNull()
  })

  it('removes global modal/button overrides and dead toolbar select rules from pricing stylesheets', () => {
    const pricingStyles = readFileSync(resolve(process.cwd(), 'src/components/usage/pricing/PricingSettings.module.scss'), 'utf8')
    const syncStyles = readFileSync(resolve(process.cwd(), 'src/components/usage/pricing/PricingSyncModal.module.scss'), 'utf8')
    const recalcStyles = readFileSync(resolve(process.cwd(), 'src/components/usage/pricing/PricingRecalculationModal.module.scss'), 'utf8')

    for (const css of [pricingStyles, syncStyles, recalcStyles]) {
      expect(css).not.toMatch(/button\[aria-haspopup=['"]listbox['"]\]/)
      expect(css).not.toMatch(/:global\(\.modal-/)
      expect(css).not.toMatch(/:global\(\.btn\b/)
    }
    expect(syncStyles).not.toMatch(/\.toolbar\s+select\b/)
    expect(recalcStyles).toMatch(/\.rangeEnd\s*\{[^}]*height:\s*var\(--keeper-control-height-md\);/)
  })
})
