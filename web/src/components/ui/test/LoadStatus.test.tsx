// @vitest-environment happy-dom

import { act, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LoadState } from '../LoadState'
import { StatusChip } from '../StatusChip'

vi.mock('react-i18next', () => {
  const t = (key: string) => key
  return {
    initReactI18next: { type: '3rdParty', init: () => undefined },
    useTranslation: () => ({ t }),
  }
})

describe('LoadState and StatusChip', () => {
  let container: HTMLDivElement
  let root: ReturnType<typeof createRoot>
  const render = (node: ReactNode) => act(async () => root.render(node))
  const tooltip = () => document.body.querySelector('[role="tooltip"]')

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

  it('uses the same row for the localized wait and the failure, without extra announcements or actions', async () => {
    await render(<LoadState />)
    const pending = container.querySelector('[data-load-pending]')!
    expect(pending.textContent).toBe('common.loading')
    expect(pending.querySelector('.loading-spinner')?.getAttribute('aria-hidden')).toBe('true')
    expect(container.querySelectorAll('[role="status"]')).toHaveLength(1)
    expect(container.querySelector('[data-load-failure], button')).toBeNull()
    await render(<LoadState failure="Could not load activity" />)
    expect(container.querySelector('[data-load-pending], .loading-spinner, [role="status"]')).toBeNull()
    const card = container.querySelector('[data-load-failure]')!
    expect(card).toBe(pending)
    expect(card.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true')
    expect(card.textContent).toBe('Could not load activity')
    expect(card.querySelector('[role="alert"]')).toBeNull()
    expect(container.querySelector('button')).toBeNull()
    await render(<StatusChip tone="warning" label="Refresh failed" />)
    expect(container.querySelector('[role="status"]')?.textContent).toBe('Refresh failed')
    expect(container.querySelector('button')).toBeNull()
  })

  it('opens the full reason by tap or focus and closes only the reason on Escape', async () => {
    const parentEscape = vi.fn()
    await render(<div onKeyDown={parentEscape}><StatusChip tone="warning" label="Collection issue" detail="redis: connection refused" /></div>)
    const trigger = container.querySelector('button')!
    expect(trigger.textContent).toBe('Collection issue')
    await act(async () => trigger.click())
    expect(tooltip()?.textContent).toBe('redis: connection refused')
    expect(trigger.getAttribute('aria-describedby')).toBe(tooltip()?.id)

    await act(async () => { trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })) })
    expect(tooltip()).toBeNull()
    expect(parentEscape).not.toHaveBeenCalled()
  })
})
