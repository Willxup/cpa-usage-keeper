// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PricingDraftPreview } from '../PricingDraftPreview'
import pricingStyles from '../PricingSettings.module.scss'

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({ t: (key: string) => key }),
}))

describe('PricingDraftPreview', () => {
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
  })

  it.each(['openai', 'claude'] as const)('renders a single cache write row without duration badge when tiered is disabled (%s)', async (style) => {
    await act(async () => root.render(
      <PricingDraftPreview
        prices={{ input: '2', output: '8', cache_read: '0.5', cache_write: '3', cache_write_long: '6' }}
        pricingStyle={style}
        tieredEnabled={false}
        modelMultiplier="2"
        branches={[]}
        conditions={[]}
        open
        onToggle={vi.fn()}
      />,
    ))
    const plan = container.querySelector('[data-preview-plan="default"]')!
    const rows = [...plan.querySelectorAll('tbody tr')]
    expect(rows).toHaveLength(4)
    expect(plan.querySelector('[data-preview-price="cache_write_long"]')).toBeNull()
    expect(plan.querySelector(`.${pricingStyles.priceDurationBadge}`)).toBeNull()
    expect(plan.querySelector('[data-preview-price="cache_write"]')?.textContent).toBe('$6')
  })

  it.each([
    ['claude', '5m', '1h'],
    ['openai', '30m', '12h'],
  ] as const)('renders two cache write rows with %s duration badges (%s / %s) when tiered is enabled', async (style, shortBadge, longBadge) => {
    await act(async () => root.render(
      <PricingDraftPreview
        prices={{ input: '10', output: '30', cache_read: '1', cache_write: '12.5', cache_write_long: '25' }}
        pricingStyle={style}
        tieredEnabled
        modelMultiplier="1.5"
        branches={[{
          id: 'branch-1',
          name: 'Long context',
          days: 'all',
          context: { type: 'gt', threshold: '200000', min: '', max: '' },
          period: { type: 'all', start: '', end: '' },
          prices: { input: '20', output: '40', cache_read: '2', cache_write: '0', cache_write_long: '' },
        }]}
        conditions={[]}
        open
        onToggle={vi.fn()}
      />,
    ))
    const defaultPlan = container.querySelector('[data-preview-plan="default"]')!
    const defaultRows = [...defaultPlan.querySelectorAll('tbody tr')]
    expect(defaultRows).toHaveLength(5)
    expect(defaultRows[3].querySelector(`.${pricingStyles.priceDurationBadge}`)?.textContent).toBe(shortBadge)
    expect(defaultRows[4].querySelector(`.${pricingStyles.priceDurationBadge}`)?.textContent).toBe(longBadge)
    expect(defaultPlan.querySelector('[data-preview-price="cache_write"]')?.textContent).toBe('$18.75')
    expect(defaultPlan.querySelector('[data-preview-price="cache_write_long"]')?.textContent).toBe('$37.5')

    const branchPlan = container.querySelector('[data-preview-plan="branch-1"]')!
    const branchBadges = [...branchPlan.querySelectorAll(`.${pricingStyles.priceDurationBadge}`)].map((el) => el.textContent)
    expect(branchBadges).toEqual([shortBadge, longBadge])
    expect(branchPlan.querySelector('[data-preview-price="cache_write"]')?.textContent).toBe('$0')
    expect(branchPlan.querySelector('[data-preview-price="cache_write_long"]')?.textContent).toBe('—')
  })
})
