// @vitest-environment happy-dom

import { act, type ComponentProps } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import type { UsageEvent } from '@/lib/types'
import { RequestEventsDetailsCard } from '../RequestEventsDetailsCard'

const event: UsageEvent = {
  id: '1', timestamp: '2026-12-01T00:00:00Z', model: 'model-a', source: 'source-a', failed: false, latency_ms: 30,
  tokens: { input_tokens: 1, output_tokens: 1, reasoning_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0, total_tokens: 2 },
}

describe('RequestEventsDetailsCard load state', () => {
  let container: HTMLDivElement
  let root: Root
  const noop = () => undefined
  const render = (props: Partial<ComponentProps<typeof RequestEventsDetailsCard>>) => act(async () => root.render(
    <RequestEventsDetailsCard events={[]} loading={false} totalCount={0} modelOptions={[]} sourceOptions={[]}
      modelFilter="__all__" sourceFilter="__all__" resultFilter="__all__"
      onModelFilterChange={noop} onSourceFilterChange={noop} onResultFilterChange={noop} {...props} />,
  ))

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
  })

  it('pairs the initial wait with a spinner and keeps the same slot on failure', async () => {
    await render({ loading: true })
    const pending = container.querySelector('[data-load-pending]')
    const slotClass = pending?.className
    expect(pending?.textContent).toBe(i18n.t('common.loading'))
    expect(pending?.querySelector('.loading-spinner')).toBeTruthy()
    expect(container.textContent).not.toContain(i18n.t('usage_stats.request_events_total_count', { count: 0 }))
    await render({ loading: true, failed: true })
    expect(container.querySelector('[data-load-pending]')).toBeNull()
    expect(container.querySelector('[data-load-failure]')?.className).toBe(slotClass)
    await render({ events: [event], totalCount: 1, loading: true })
    expect(container.textContent).toContain('model-a')
    expect(container.querySelector('[data-load-pending], [data-load-failure]')).toBeNull()
  })

  it('never describes a failed load as an empty result', async () => {
    const empty = i18n.t('usage_stats.request_events_empty_title')
    await render({})
    expect(container.textContent).toContain(empty)

    for (const loading of [false, true]) {
      await render({ failed: true, loading })
      expect(container.textContent).not.toContain(empty)
      const failure = container.querySelector('[data-load-failure]')
      expect(failure?.textContent).toBe('Unable to load request events.')
      expect(failure?.querySelector('svg')).toBeTruthy()
      expect(failure?.querySelector('button')).toBeNull()
      expect(container.textContent).not.toMatch(/Retry|Loading\.\.\./)
      expect(container.textContent).not.toContain(i18n.t('usage_stats.request_events_total_count', { count: 0 }))
    }
  })

  it('keeps loaded rows and the same pagination action when automatic loading stops', async () => {
    const onLoadMore = vi.fn()
    await render({ events: [event], totalCount: 2, hasMore: true, autoLoadMore: false, onLoadMore })
    expect(container.querySelector('[data-load-failure]')).toBeNull()
    expect(container.textContent).toContain('model-a')
    expect(container.querySelector('[data-tone]')).toBeNull()
    expect(container.textContent).not.toContain('Retry')
    const more = [...container.querySelectorAll('button')].find((button) => button.textContent === 'Load more')!
    await act(async () => more.click())
    expect(onLoadMore).toHaveBeenCalledTimes(1)
  })
})
