// @vitest-environment happy-dom

import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import type { UsageEvent } from '@/lib/types'
import { RequestEventsTestCard } from './requestEventsFixtures'

const sampleEvent: UsageEvent = {
  id: '1',
  timestamp: '2026-09-07T01:00:00Z',
  model: 'gpt-5',
  source: 'Team source',
  failed: false,
  latency_ms: 100,
  tokens: {
    input_tokens: 10,
    output_tokens: 20,
    reasoning_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
    total_tokens: 30,
  },
}

describe('RequestEventsDetailsCard toolbar actions and scroll reset', () => {
  let container: HTMLDivElement
  let root: Root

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

  it('places Import strictly between Columns and Export when onImportOpen is provided and omits it otherwise', async () => {
    const onImportOpen = vi.fn()
    await act(async () => {
      root.render(<RequestEventsTestCard events={[sampleEvent]} />)
    })
    expect(container.querySelector('[data-request-events-import-trigger]')).toBeNull()

    await act(async () => {
      root.render(<RequestEventsTestCard events={[sampleEvent]} onImportOpen={onImportOpen} onExport={() => undefined} />)
    })

    const actions = container.querySelector<HTMLElement>('[class*="requestEventsActions"]')!
    const buttons = Array.from(actions.querySelectorAll<HTMLButtonElement>('button'))
    expect(buttons.map((button) => button.textContent?.trim())).toEqual(['Columns', 'Import', 'Export'])

    await act(async () => container.querySelector<HTMLButtonElement>('[data-request-events-import-trigger]')!.click())
    expect(onImportOpen).toHaveBeenCalledTimes(1)
  })

  it('keeps both disabled transfer buttons visible without opening the import dialog or export menu', async () => {
    const onImportOpen = vi.fn(), onExport = vi.fn()
    await act(async () => {
      root.render(<RequestEventsTestCard events={[sampleEvent]} onImportOpen={onImportOpen} onExport={onExport} importExportDisabled />)
    })

    const importButton = container.querySelector<HTMLButtonElement>('[data-request-events-import-trigger]')!
    const exportButton = container.querySelector<HTMLButtonElement>('button[aria-haspopup="menu"]')!
    expect(importButton.disabled).toBe(true)
    expect(exportButton.disabled).toBe(true)
    await act(async () => {
      importButton.click()
      exportButton.click()
    })
    expect(onImportOpen).not.toHaveBeenCalled()
    expect(onExport).not.toHaveBeenCalled()
    expect(container.querySelector('[role="menu"]')).toBeNull()
  })

  it('resets table scroll position to top and notifies onTablePositionChange(true) when scrollResetVersion increments', async () => {
    const onTablePositionChange = vi.fn()
    await act(async () => {
      root.render(
        <RequestEventsTestCard
          events={[sampleEvent]}
          scrollResetVersion={0}
          onTablePositionChange={onTablePositionChange}
        />,
      )
    })

    const initialScroller = container.querySelector<HTMLDivElement>('[class*="requestEventsTableWrapper"]')!
    initialScroller.scrollTop = 320
    onTablePositionChange.mockClear()

    await act(async () => {
      root.render(
        <RequestEventsTestCard
          events={[sampleEvent]}
          scrollResetVersion={1}
          onTablePositionChange={onTablePositionChange}
        />,
      )
    })

    const nextScroller = container.querySelector<HTMLDivElement>('[class*="requestEventsTableWrapper"]')!
    expect(nextScroller).not.toBe(initialScroller)
    expect(nextScroller.scrollTop).toBe(0)
    expect(onTablePositionChange).toHaveBeenCalledWith(true)
  })
})
