// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CalendarMonth, buildCalendarWeekdayLabels, shiftCalendarMonth, type CalendarMonthProps } from '../CalendarMonth'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const labels = {
  previousMonth: 'Previous month',
  nextMonth: 'Next month',
  dayStates: { startEnd: 'start and end', start: 'start', end: 'end', inRange: 'in range' },
}

describe('CalendarMonth', () => {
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
  })

  const render = (props: Partial<CalendarMonthProps>) => act(async () => root.render(
    <CalendarMonth
      month="2026-12"
      onMonthChange={vi.fn()}
      canGoPrevious
      canGoNext
      selection={{ mode: 'single', value: null }}
      isDayAvailable={() => true}
      onSelectDay={vi.fn()}
      locale="en-US"
      labels={labels}
      {...props}
    />,
  ))
  const cell = (day: string) => container.querySelector<HTMLButtonElement>(`[data-calendar-cell="${day}"]`)!

  it('localizes weekday headings and shifts months across years', () => {
    expect(buildCalendarWeekdayLabels('en-US')).toEqual(['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'])
    expect(buildCalendarWeekdayLabels('zh-CN')).toEqual(['周日', '周一', '周二', '周三', '周四', '周五', '周六'])
    expect(shiftCalendarMonth('2026-12', 1)).toBe('2027-01')
    expect(shiftCalendarMonth('2027-01', -1)).toBe('2026-12')
  })

  it('selects a single day without range decorations and keeps unavailable days disabled', async () => {
    const onSelectDay = vi.fn()
    await render({ selection: { mode: 'single', value: '2026-12-23' }, isDayAvailable: (day) => day >= '2026-12-05', onSelectDay })

    expect(container.querySelectorAll('[data-calendar-cell]')).toHaveLength(42)
    expect(cell('2026-12-23').getAttribute('aria-pressed')).toBe('true')
    expect(cell('2026-12-23').getAttribute('aria-label')).toBe('Wednesday, December 23, 2026')
    expect(container.querySelector('[data-calendar-in-range]')).toBeNull()
    expect(cell('2026-12-04').disabled).toBe(true)
    expect(cell('2026-12-04').hasAttribute('data-calendar-day')).toBe(false)
    // 网格补齐的下月日期标记为月外，但仍可选择。
    expect(cell('2027-01-02').hasAttribute('data-calendar-outside-month')).toBe(true)

    await act(async () => cell('2027-01-02').click())
    expect(onSelectDay).toHaveBeenCalledWith('2027-01-02')
  })

  it('draws range bands that close at endpoints and week boundaries', async () => {
    await render({ selection: { mode: 'range', start: '2026-12-04', end: '2026-12-08' } })

    expect([...container.querySelectorAll('[data-calendar-in-range]')].map((element) => element.getAttribute('data-calendar-cell')))
      .toEqual(['2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'])
    // 12-05 是周六、12-06 是周日：色带在周末换行处收口再重新开始。
    expect(cell('2026-12-05').hasAttribute('data-calendar-range-row-end')).toBe(true)
    expect(cell('2026-12-06').hasAttribute('data-calendar-range-row-start')).toBe(true)
    expect(cell('2026-12-04').getAttribute('aria-label')).toBe('Friday, December 4, 2026, start')
    expect(cell('2026-12-06').getAttribute('aria-label')).toBe('Sunday, December 6, 2026, in range')
  })

  it('navigates months only when allowed', async () => {
    const onMonthChange = vi.fn()
    await render({ onMonthChange, canGoPrevious: false })
    const previous = container.querySelector<HTMLButtonElement>('button[aria-label="Previous month"]')!
    const next = container.querySelector<HTMLButtonElement>('button[aria-label="Next month"]')!

    expect(previous.disabled).toBe(true)
    await act(async () => next.click())
    expect(onMonthChange).toHaveBeenCalledWith('2027-01')
    expect(container.querySelector('[data-calendar-month]')?.getAttribute('data-calendar-month')).toBe('2026-12')
  })
})
