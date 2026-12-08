// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError } from '@/lib/api'
import type { ModelPricingConfig } from '@/lib/types'
import { ModelPricingBranchEditor } from '../ModelPricingBranchEditor'
import { ModelPricingEditor } from '../ModelPricingEditor'
import { makePricingBranchDraft, type PricingBranchDraft } from '../pricingBranchDraft'
import { selectOption } from './selectOption'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  Trans: ({ i18nKey }: { i18nKey: string }) => i18nKey,
  useTranslation: () => ({ t: (key: string, params?: Record<string, unknown>) => (
    params ? `${key}:${JSON.stringify(params)}` : key
  ) }),
}))

const config: ModelPricingConfig = {
  model: 'saved-model', pricing_style: 'claude', cache_write_default_tier: 'short',
  base_prices: { input: 1, output: 2, cache_read: 0.5, cache_write: 3, cache_write_long: null },
  model_multiplier: 1, conditional_multipliers: [], branches: [],
}

const branch = (): PricingBranchDraft => ({
  ...makePricingBranchDraft(null, { input: '1', output: '2', cache_read: '0.5', cache_write: '3' }, 'branch'),
  name: 'Test', period: { type: 'all', start: '09:10', end: '17:20' },
})

const triggerFor = (path: string, minute = false): HTMLButtonElement => {
  const attribute = minute ? 'data-pricing-minute' : 'data-pricing-field'
  const trigger = document.querySelector<HTMLButtonElement>(`[${attribute}="${path}"]`)
  expect(trigger, `missing select ${path}${minute ? ' minute' : ''}`).not.toBeNull()
  return trigger!
}

const key = async (trigger: HTMLElement, value: string) => {
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })))
}

const labelledElements = (owner: HTMLElement) =>
  (owner.getAttribute('aria-labelledby') ?? '')
    .split(/\s+/)
    .filter(Boolean)
    .map((id) => document.getElementById(id))

// 每个标题都按可访问关联获取，然后模拟真实事件顺序及常用的键盘路径。
const assertSelectInteraction = async (trigger: HTMLButtonElement, title: string, name = title) => {
  const titleOwner = name === title ? trigger : trigger.closest('[role="group"]')!
  const labels = labelledElements(titleOwner)
  const [heading] = labels
  const expectedLabels = name === title ? [title, trigger.textContent] : [title]
  expect(labels.map((label) => label?.textContent)).toEqual(expectedLabels)
  if (name !== title) {
    expect(trigger.getAttribute('aria-label')).toBe(`${name}: ${trigger.textContent?.trim()}`)
  }
  expect(trigger.closest('label')).toBeNull()

  await act(async () => trigger.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await act(async () => heading!.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  await act(async () => heading!.click())
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.querySelectorAll('button[aria-haspopup="listbox"][aria-expanded="true"]')).toHaveLength(0)

  await act(async () => trigger.click())
  await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })))
  expect(trigger.getAttribute('aria-expanded')).toBe('false')

  trigger.focus()
  await key(trigger, 'ArrowDown')
  expect(trigger.getAttribute('aria-expanded')).toBe('true')
  await key(trigger, 'Escape')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(document.activeElement).toBe(trigger)

  const previous = trigger.textContent
  await key(trigger, 'ArrowDown')
  await key(trigger, 'ArrowDown')
  await key(trigger, 'Enter')
  expect(trigger.getAttribute('aria-expanded')).toBe('false')
  expect(trigger.textContent).not.toBe(previous)
  expect(document.activeElement).toBe(trigger)
}

const setInput = async (input: HTMLInputElement, value: string) => {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('pricing editor select headings', () => {
  let container: HTMLDivElement
  let root: Root
  beforeEach(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })
  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  it('keeps add model, style, tiered switch and default tier menus labelled and operable', async () => {
    await act(async () => root.render(<ModelPricingEditor open initialConfig={null} modelOptions={['model-a', 'model-b']}
      onClose={vi.fn()} onSave={vi.fn()} />))
    await assertSelectInteraction(triggerFor('model'), 'usage_stats.pricing_settings_model')
    const style = triggerFor('pricing_style')
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    expect(tierSwitch.type).toBe('checkbox')
    expect(tierSwitch.checked).toBe(false)
    expect(tierSwitch.labels?.[0]?.textContent).toBe('usage_stats.pricing_settings_tiered_cache_write')
    await assertSelectInteraction(style, 'usage_stats.model_price_style')
    expect(style.textContent).toBe('usage_stats.model_price_style_claude')
    expect(tierSwitch.checked).toBe(true)
    const tier = triggerFor('cache_write_default_tier')
    await selectOption(tier, '1h')
    expect(tier.textContent).toBe('1h')
    await assertSelectInteraction(tier, 'usage_stats.pricing_settings_cache_write_default_tier')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('keeps edit style, tiered switch and default tier menus labelled and operable', async () => {
    await act(async () => root.render(<ModelPricingEditor open initialConfig={config} modelOptions={[]} onClose={vi.fn()} onSave={vi.fn()} />))
    const tierSwitch = document.querySelector<HTMLInputElement>('[data-pricing-field="cache_write_tiered"]')!
    expect(tierSwitch.type).toBe('checkbox')
    expect(tierSwitch.checked).toBe(true)
    expect(tierSwitch.labels?.[0]?.textContent).toBe('usage_stats.pricing_settings_tiered_cache_write')
    await assertSelectInteraction(triggerFor('cache_write_default_tier'), 'usage_stats.pricing_settings_cache_write_default_tier')
    await assertSelectInteraction(triggerFor('pricing_style'), 'usage_stats.model_price_style')
    // 编辑模式下切换风格保持开关开启，下拉文案切为 OpenAI 30m/12h。
    expect(tierSwitch.checked).toBe(true)
    expect(['30m', '12h']).toContain(triggerFor('cache_write_default_tier').textContent)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
  })

  it('keeps context, period and both clock selects independently labelled and operable', async () => {
    await act(async () => root.render(<ModelPricingBranchEditor formId="branch-form" initialDraft={branch()} otherBranches={[]}
      mode="edit" pricingStyle="claude" tieredEnabled onCancel={vi.fn()} onSave={vi.fn()} />))
    await assertSelectInteraction(triggerFor('context.type'), 'usage_stats.pricing_settings_branch_context')
    await assertSelectInteraction(triggerFor('period.type'), 'usage_stats.pricing_settings_branch_period:{"timezone":""}')
    for (const [path, label] of [['period.start', 'usage_stats.pricing_settings_branch_start'], ['period.end', 'usage_stats.pricing_settings_branch_end']]) {
      await assertSelectInteraction(triggerFor(path), label, `${label} · HH`)
      await assertSelectInteraction(triggerFor(path, true), label, `${label} · mm`)
    }
    await selectOption(triggerFor('period.start'), '12')
    await selectOption(triggerFor('period.start', true), '30')
    expect(triggerFor('period.start').textContent).toBe('12')
    expect(triggerFor('period.start', true).textContent).toBe('30')
  })

  it.each([
    ['add', 'model'], ['add', 'pricing_style'], ['edit', 'pricing_style'],
  ] as const)('preserves %s model %s error descriptions and focus', async (mode, path) => {
    const onSave = vi.fn().mockRejectedValue(new ApiError('invalid', 400, 'invalid_pricing', [{ path, code: 'invalid' }]))
    await act(async () => root.render(<ModelPricingEditor open initialConfig={mode === 'add' ? null : config}
      modelOptions={['model-a', 'model-b']} onClose={vi.fn()} onSave={onSave} />))
    if (mode === 'add') {
      for (const price of ['input', 'output', 'cache_read', 'cache_write']) {
        await setInput(document.querySelector<HTMLInputElement>(`[data-pricing-field="base_prices.${price}"]`)!, '1')
      }
    }
    await act(async () => document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })))
    expect(onSave).toHaveBeenCalledOnce()
    const trigger = triggerFor(path)
    expect(trigger.getAttribute('aria-invalid')).toBe('true')
    expect(document.getElementById(trigger.getAttribute('aria-describedby')!)?.textContent).toBe('usage_stats.pricing_settings_error_invalid')
    expect(labelledElements(trigger).map((label) => label?.textContent)).toEqual([
      path === 'model' ? 'usage_stats.pricing_settings_model' : 'usage_stats.model_price_style',
      trigger.textContent,
    ])
    expect(document.activeElement).toBe(trigger)
  })

  it.each(['context.type', 'period.type', 'period.start', 'period.end'])('preserves branch %s error descriptions and focus', async (path) => {
    const draft = branch()
    draft.period = { type: 'window', start: '09:10', end: '17:20' }
    await act(async () => root.render(<ModelPricingBranchEditor formId="branch-form" initialDraft={draft} otherBranches={[]}
      mode="edit" pricingStyle="claude" tieredEnabled initialErrors={{ [path]: 'invalid' }} onCancel={vi.fn()} onSave={vi.fn()} />))
    const trigger = triggerFor(path)
    expect(trigger.getAttribute('aria-invalid')).toBe('true')
    const description = trigger.getAttribute('aria-describedby')!
    expect(document.getElementById(description)?.textContent).toBe('usage_stats.pricing_settings_error_invalid')
    const titleOwner = trigger.closest('[role="group"]') ?? trigger
    expect(labelledElements(titleOwner)[0]).toBeTruthy()
    expect(document.activeElement).toBe(trigger)
    if (path.startsWith('period.') && !path.endsWith('.type')) {
      const minute = triggerFor(path, true)
      expect(minute.getAttribute('aria-invalid')).toBe('true')
      expect(minute.getAttribute('aria-describedby')).toBe(description)
      expect(minute.closest('[role="group"]')).toBe(titleOwner)
    }
  })
})
