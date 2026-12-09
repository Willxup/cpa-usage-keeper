// @vitest-environment happy-dom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DateTimeField, parseDateTimeFieldValue } from '../DateTimeField'
import { Modal } from '../Modal'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

vi.mock('react-i18next', () => {
  const t = (key: string) => key
  return { initReactI18next: { type: '3rdParty', init: () => undefined }, useTranslation: () => ({ t }) }
})

const labels = { previousMonth: 'Previous month', nextMonth: 'Next month', hour: 'Hour', minute: 'Minute', second: 'Second' }

function ControlledField({ initial, onChange = vi.fn(), minDate }: { initial: string | null; onChange?: (value: string) => void; minDate?: string }) {
  const [value, setValue] = useState(initial)
  return (
    <DateTimeField
      label="Expires"
      value={value}
      onChange={(next) => { setValue(next); onChange(next) }}
      placeholder="Pick a time"
      initialMonth="2026-12"
      minDate={minDate}
      locale="en-US"
      labels={labels}
    />
  )
}

describe('DateTimeField', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(() => {
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const trigger = () => document.querySelector<HTMLButtonElement>('[data-date-time-field-trigger]')!
  const panel = () => document.querySelector('[data-date-time-field-panel]')
  const day = (value: string) => document.querySelector<HTMLButtonElement>(`[data-calendar-cell="${value}"]`)!
  const hourTrigger = () => document.querySelector<HTMLButtonElement>('[data-date-time-field-hour]')!

  it('parses only complete wall-clock values', () => {
    expect(parseDateTimeFieldValue('2026-12-23 18:20:05')).toEqual({ date: '2026-12-23', hour: '18', minute: '20', second: '05' })
    expect(parseDateTimeFieldValue('2026-12-23 18:20')).toBeNull()
    expect(parseDateTimeFieldValue('2026-12-23T18:20:05')).toBeNull()
    expect(parseDateTimeFieldValue(null)).toBeNull()
  })

  it('starts empty, uses the default time for the first date, then keeps the chosen time', async () => {
    const onChange = vi.fn()
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => undefined)
    await act(async () => root.render(<ControlledField initial={null} onChange={onChange} />))
    expect(trigger().textContent).toContain('Pick a time')
    expect(panel()).toBeNull()
    // 读屏名称由标签和当前值（这里是占位文案）组成。
    const accessibleName = () => trigger().getAttribute('aria-labelledby')!.split(' ').map((id) => document.getElementById(id)?.textContent).join(' ')
    expect(accessibleName()).toMatch(/Pick a time$/)

    await act(async () => trigger().click())
    expect(trigger().getAttribute('aria-expanded')).toBe('true')
    // 展开后把面板滚进可视区域，用户不必手动下拉。
    expect(scrollIntoView).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }))
    expect(scrollIntoView.mock.contexts[0]).toBe(panel())
    // 还没选日期时不能单独调时分。
    expect(hourTrigger().disabled).toBe(true)
    await act(async () => day('2026-12-23').click())
    expect(onChange).toHaveBeenLastCalledWith('2026-12-23 00:00:00')

    const pick = async (selector: string, text: string) => {
      await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
      await act(async () => [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')].find((option) => option.textContent === text)!.click())
    }
    await pick('[data-date-time-field-hour]', '18')
    expect(onChange).toHaveBeenLastCalledWith('2026-12-23 18:00:00')
    await pick('[data-date-time-field-second]', '45')
    expect(onChange).toHaveBeenLastCalledWith('2026-12-23 18:00:45')

    await act(async () => day('2026-12-30').click())
    expect(onChange).toHaveBeenLastCalledWith('2026-12-30 18:00:45')
    expect(trigger().textContent).toContain('2026-12-30 18:00:45')
    expect(accessibleName()).toMatch(/2026-12-30 18:00:45$/)
  })

  it('follows external value changes to the new month and blocks days before the minimum', async () => {
    const render = (value: string) => root.render(
      <DateTimeField label="Expires" value={value} onChange={vi.fn()} placeholder="Pick" initialMonth="2026-12" minDate="2026-12-05" locale="en-US" labels={labels} />,
    )
    await act(async () => render('2026-12-10 18:20:00'))
    await act(async () => trigger().click())
    expect(day('2026-12-04').disabled).toBe(true)
    expect(document.querySelector<HTMLButtonElement>('button[aria-label="Previous month"]')!.disabled).toBe(true)

    await act(async () => render('2027-01-10 18:20:00'))
    expect(document.querySelector('[data-calendar-month]')?.getAttribute('data-calendar-month')).toBe('2027-01')
    expect(day('2027-01-10').getAttribute('aria-pressed')).toBe('true')
  })

  it('closes the panel before the surrounding modal on Escape', async () => {
    vi.useFakeTimers()
    const onClose = vi.fn()
    try {
      await act(async () => root.render(<Modal open title="Edit" onClose={onClose}><ControlledField initial="2026-12-10 18:20:00" /></Modal>))
      await act(async () => { vi.runOnlyPendingTimers() })
      await act(async () => trigger().click())
      day('2026-12-11').focus()

      await act(async () => {
        day('2026-12-11').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(panel()).toBeNull()
      expect(onClose).not.toHaveBeenCalled()
      expect(document.activeElement).toBe(trigger())

      await act(async () => {
        trigger().dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(onClose).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
