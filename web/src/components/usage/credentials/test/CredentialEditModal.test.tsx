// @vitest-environment happy-dom
import { act, useRef, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CredentialEditModal } from '../CredentialEditModal'
import { AiProviderCredentialsSection } from '../AiProviderCredentialsSection'
import { CredentialsSection } from '../CredentialsSection'
import { createAiProviderSectionProps, createCredentialSectionProps } from './credentialSectionFixtures'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { ApiError } from '@/lib/api'
import type { CredentialDetailSelection, CredentialEditChange } from '../credentialViewModels'

globalThis.IS_REACT_ACT_ENVIRONMENT = true
vi.mock('react-i18next', () => ({ initReactI18next: { type: '3rdParty', init: () => undefined }, useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }))
const selection = (type = 'codex'): CredentialDetailSelection => ({
  kind: type === 'codex' ? 'credential' : 'ai-provider',
  row: { displayName: 'Office', identity: { id: '7', identity: 'idx/one', type, alias: 'Office', priority: 5, disabled: false } },
} as CredentialDetailSelection)
const field = (key: string) => {
  const label = Array.from(document.querySelectorAll('label')).find((el) => el.textContent === `usage_stats.credentials_edit_${key}`)!
  return document.getElementById(label.htmlFor) as HTMLInputElement
}
async function change(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value)
    el.dispatchEvent(new Event('input', { bubbles: true }))
  })
}
const button = (key: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((el) => el.textContent === `common.${key}`)!

describe('credential unified editor', () => {
  let container: HTMLDivElement
  let root: Root
  const onClose = vi.fn()
  const onSaved = vi.fn()
  beforeEach(() => {
    useNotificationStore.getState().clear()
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
    onClose.mockClear(); onSaved.mockClear()
  })
  afterEach(async () => { await act(async () => root.unmount()); container.remove() })
  const render = async (onSaveField: (change: CredentialEditChange) => Promise<void>, type = 'codex') => {
    await act(async () => root.render(<CredentialEditModal selection={selection(type)} onClose={onClose} onSaved={onSaved} onSaveField={onSaveField} />))
  }

  it('opens all fields without sending requests and cancels an unsaved draft', async () => {
    const save = vi.fn(async () => undefined)
    await render(save)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(field('alias').value).toBe('Office')
    expect(field('priority').value).toBe('5')
    expect(button('save').disabled).toBe(true)
    await change(field('alias'), 'Draft')
    await act(async () => button('cancel').click())
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(save).not.toHaveBeenCalled()
  })

  it('preserves the draft and retries only unsaved fields after partial success', async () => {
    let fail = true
    const save = vi.fn(async (change: CredentialEditChange) => {
      if (change.field === 'priority' && fail) { fail = false; throw new Error('upstream failed') }
    })
    await render(save)
    await change(field('alias'), 'Home')
    await change(field('priority'), '-2')
    await act(async () => document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.click())
    await act(async () => button('save').click())
    expect(save.mock.calls.map(([change]) => change.field)).toEqual(['alias', 'priority'])
    expect(onSaved).not.toHaveBeenCalled()
    expect(field('alias').value).toBe('Home')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'warning', message: 'usage_stats.credentials_edit_partial' }])
    await act(async () => button('save').click())
    expect(save.mock.calls.map(([change]) => change)).toEqual([
      { field: 'alias', value: 'Home' }, { field: 'priority', value: -2 },
      { field: 'priority', value: -2 }, { field: 'disabled', value: true },
    ])
    expect(onSaved).toHaveBeenCalledTimes(1)
  })

  it('shows the general edit error when priority saving returns HTTP 502', async () => {
    const save = vi.fn(async () => { throw new ApiError('upstream failed', 502) })
    await render(save)
    await change(field('priority'), '6')
    await act(async () => button('save').click())
    expect(useNotificationStore.getState().toasts[0]?.message).toContain('usage_stats.credentials_edit_failed')
  })

  it('keeps a conflicting provider draft open and asks the user to refresh', async () => {
    const save = vi.fn(async () => { throw new ApiError('credential configuration changed', 412) })
    await render(save, 'openai')
    await change(field('priority'), '6')
    await act(async () => button('save').click())
    expect(useNotificationStore.getState().toasts[0]?.message).toContain('usage_stats.credentials_config_changed')
    expect(field('priority').value).toBe('6')
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(save).toHaveBeenCalledTimes(1)
    expect(onSaved).not.toHaveBeenCalled()
  })

  it('rejects invalid priority before saving any field and permits an explicit zero', async () => {
    const save = vi.fn(async () => undefined)
    await render(save)
    await change(field('alias'), '')
    await change(field('priority'), '1.5')
    await act(async () => button('save').click())
    expect(save).not.toHaveBeenCalled()
    expect(useNotificationStore.getState().toasts[0]?.message).toContain('credentials_priority_invalid')
    await change(field('priority'), '0')
    await act(async () => button('save').click())
    expect(save.mock.calls).toEqual([[{ field: 'alias', value: '' }], [{ field: 'priority', value: 0 }]])
  })

  it('keeps unsupported provider status read-only and explains OpenAI priority scope', async () => {
    const save = vi.fn(async () => undefined)
    await render(save, 'openai')
    expect(document.querySelector<HTMLInputElement>('input[type="checkbox"]')!.disabled).toBe(true)
    expect(document.body.textContent).toContain('credentials_edit_unsupported')
    expect(document.body.textContent).toContain('credentials_priority_openai_scope')
    await change(field('priority'), '7')
    await act(async () => button('save').click())
    expect(save.mock.calls).toEqual([[{ field: 'priority', value: 7 }]])
  })

  it('locks fields and closure during an outstanding save', async () => {
    let finish!: () => void
    const save = vi.fn(() => new Promise<void>((resolve) => { finish = resolve }))
    await render(save)
    await change(field('alias'), 'New')
    await act(async () => button('save').click())
    expect(field('alias').disabled).toBe(true)
    expect(button('cancel').disabled).toBe(true)
    await act(async () => document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(onClose).not.toHaveBeenCalled()
    await act(async () => finish())
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
  it.each(['cancel', 'escape', 'save'])('restores focus to the opener after %s closes the modal', async (action) => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return <><button onClick={() => setOpen(true)}>Edit</button>{open && <CredentialEditModal selection={selection()} onClose={() => setOpen(false)} onSaved={() => setOpen(false)} onSaveField={async () => undefined} />}</>
    }
    await act(async () => root.render(<Harness />))
    const trigger = container.querySelector<HTMLButtonElement>('button')!
    await act(async () => { trigger.focus(); trigger.click() })
    if (action === 'save') await change(field('alias'), 'Updated')
    await act(async () => {
      field('alias').focus()
      if (action === 'escape') document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      else button(action).click()
    })
    expect(document.activeElement).toBe(trigger)
  })

  it.each(['credential', 'ai-provider'])('focuses the local %s filter without toggling it when saving removes the original row', async (kind) => {
    function Harness() {
      const fallbackRef = useRef<HTMLInputElement | null>(null)
      const [open, setOpen] = useState(false)
      const [visible, setVisible] = useState(true)
      return <main>
        {kind === 'credential'
          ? <CredentialsSection {...createCredentialSectionProps()} editFallbackRef={fallbackRef} />
          : <AiProviderCredentialsSection {...createAiProviderSectionProps()} editFallbackRef={fallbackRef} />}
        {visible && <button data-test-edit onClick={() => setOpen(true)}>Edit</button>}
        {open && <CredentialEditModal selection={selection()} fallbackFocusRef={fallbackRef} onClose={() => setOpen(false)} onSaved={() => setOpen(false)} onSaveField={async () => { setVisible(false) }} />}
      </main>
    }
    await act(async () => root.render(<Harness />))
    const trigger = container.querySelector<HTMLButtonElement>('[data-test-edit]')!
    await act(async () => { trigger.focus(); trigger.click() })
    await change(field('alias'), 'Updated')
    await act(async () => button('save').click())
    expect(trigger.isConnected).toBe(false)
    expect(document.activeElement).toBe(container.querySelector('input[type="checkbox"]'))
    expect((document.activeElement as HTMLInputElement).checked).toBe(false)
  })

  it('ignores IME confirmation and saves once on the following ordinary Enter', async () => {
    const save = vi.fn(async () => undefined)
    await render(save)
    const input = field('alias')
    await change(input, 'New alias')
    const key = async (options: KeyboardEventInit = {}) => {
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options })))
    }
    await key({ isComposing: true })
    expect(save).not.toHaveBeenCalled()
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    await key()
    expect(save).not.toHaveBeenCalled()
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
    await key({ keyCode: 229 })
    expect(save).not.toHaveBeenCalled()
    await key()
    expect(save).toHaveBeenCalledTimes(1)
    expect(save).toHaveBeenCalledWith({ field: 'alias', value: 'New alias' })
  })

  it('keeps the draft open when Escape cancels IME composition', async () => {
    const save = vi.fn(async () => undefined)
    await render(save)
    const input = field('alias')
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true })))
    const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
    await act(async () => input.dispatchEvent(escape))
    expect(escape.defaultPrevented).toBe(false)
    expect(document.querySelector('[role="dialog"]')).not.toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    expect(save).not.toHaveBeenCalled()
    await act(async () => input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true })))
    for (const options of [{ isComposing: true }, { keyCode: 229 }]) {
      await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true, ...options })))
      expect(document.querySelector('[role="dialog"]')).not.toBeNull()
      expect(onClose).not.toHaveBeenCalled()
    }
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

})

describe('credential subscription editor', () => {
  let container: HTMLDivElement
  let root: Root
  const billing = {
    auto_renew: false, interval: 'month', interval_count: 1,
    current_period_start: '2026-11-23T18:20:00+08:00', current_period_end: '2026-12-23T18:20:00+08:00',
    remind_at: '2026-12-16T18:20:00+08:00', urgent_at: '2026-12-20T18:20:00+08:00',
    last_renewed_at: null, last_renewed_by: null,
  } as const
  const billedSelection = (overrides: Record<string, unknown> = {}): CredentialDetailSelection => ({
    kind: 'credential',
    row: { displayName: 'Office', identity: { id: '7', identity: 'idx/one', type: 'codex', alias: 'Office', priority: 5, disabled: false, subscription_billing: billing, ...overrides } },
  } as CredentialDetailSelection)

  beforeEach(() => {
    useNotificationStore.getState().clear()
    // 只固定 Date，弹框和月历的其余定时器照常运行。
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-05T10:20:00Z'))
    container = document.createElement('div'); document.body.appendChild(container); root = createRoot(container)
  })
  afterEach(async () => { await act(async () => root.unmount()); container.remove(); vi.useRealTimers() })

  const render = async (value: CredentialDetailSelection, onSaveField: (change: CredentialEditChange) => Promise<void>) => {
    await act(async () => root.render(<CredentialEditModal selection={value} timeZone="Asia/Shanghai" onClose={vi.fn()} onSaved={vi.fn()} onSaveField={onSaveField} />))
  }
  const editor = () => document.querySelector<HTMLFieldSetElement>('[data-credential-subscription-editor]')
  const fieldTrigger = () => document.querySelector<HTMLButtonElement>('[data-date-time-field-trigger]')!
  const bump = () => document.querySelector<HTMLButtonElement>('[data-credential-subscription-bump]')!
  const pill = (text: string) => Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find((el) => el.textContent === text)!

  it('is only offered for credentials', async () => {
    await act(async () => root.render(<CredentialEditModal selection={selection('openai')} onClose={vi.fn()} onSaved={vi.fn()} onSaveField={async () => undefined} />))
    expect(editor()).toBeNull()
  })

  it('creates a subscription from the picked date with the default midnight time', async () => {
    const save = vi.fn(async () => undefined)
    await render(selection(), save)
    expect(fieldTrigger().textContent).toContain('usage_stats.credentials_subscription_billing_period_end_placeholder')
    expect(button('save').disabled).toBe(true)

    await act(async () => fieldTrigger().click())
    // 月历从项目时区的当前月份开始。
    expect(document.querySelector('[data-calendar-month]')?.getAttribute('data-calendar-month')).toBe('2026-12')
    await act(async () => document.querySelector<HTMLButtonElement>('[data-calendar-cell="2026-12-31"]')!.click())
    await act(async () => button('save').click())
    expect(save.mock.calls).toEqual([[{ field: 'subscription_billing', value: { auto_renew: false, interval: 'month', interval_count: 1, current_period_end: '2026-12-31 00:00:00' }, expectedPeriodEnd: null }]])
  })

  it('bumps the draft by one cycle, restarting from now when it already expired', async () => {
    const save = vi.fn(async () => undefined)
    await render(billedSelection(), save)
    expect(fieldTrigger().textContent).toContain('2026-12-23 18:20:00')
    await act(async () => bump().click())
    expect(fieldTrigger().textContent).toContain('2027-01-23 18:20:00')
    // 草稿顺延不会立即保存。
    expect(save).not.toHaveBeenCalled()

    await act(async () => root.unmount())
    root = createRoot(container)
    await render(billedSelection({ subscription_billing: { ...billing, current_period_end: '2026-12-02T18:20:00+08:00' } }), save)
    await act(async () => bump().click())
    // 项目时区当前时刻是 12-05 18:20，过期后从现在起算一个月。
    expect(fieldTrigger().textContent).toContain('2027-01-05 18:20:00')
  })

  it('decides whether the draft expired at click time', async () => {
    // 打开时还剩 30 秒；一分钟后才点 +1 月，此时已过期，应从点击时刻起算。
    await render(billedSelection({ subscription_billing: { ...billing, current_period_end: '2026-12-05T18:20:30+08:00' } }), vi.fn(async () => undefined))
    vi.setSystemTime(new Date('2026-12-05T10:21:00Z'))
    await act(async () => bump().click())
    expect(fieldTrigger().textContent).toContain('2027-01-05 18:21:00')
  })

  it('rejects invalid custom days, then saves a custom cycle and auto-renew', async () => {
    const save = vi.fn(async () => undefined)
    await render(billedSelection(), save)
    await act(async () => pill('usage_stats.credentials_subscription_billing_cycle_custom').click())
    const days = document.querySelector<HTMLInputElement>('input[aria-label="usage_stats.credentials_subscription_billing_custom_days_label"]')!
    // 刚切到自定义、还没填写时不标红；提交被拦下后再标出。
    expect(days.getAttribute('aria-invalid')).not.toBe('true')
    await act(async () => button('save').click())
    expect(save).not.toHaveBeenCalled()
    expect(days.getAttribute('aria-invalid')).toBe('true')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(useNotificationStore.getState().toasts[0]?.message).toContain('credentials_subscription_billing_invalid_cycle')
    expect(document.activeElement).toBe(days)

    // 改动草稿后天数报错随之清除。
    await change(days, '0')
    expect(document.querySelector('[role="alert"]')).toBeNull()
    await act(async () => button('save').click())
    expect(save).not.toHaveBeenCalled()
    expect(days.getAttribute('aria-invalid')).toBe('true')

    await change(days, '28')
    await act(async () => pill('usage_stats.credentials_subscription_billing_mode_auto').click())
    await act(async () => button('save').click())
    expect(save.mock.calls).toEqual([[{ field: 'subscription_billing', value: { auto_renew: true, interval: 'day', interval_count: 28, current_period_end: '2026-12-23 18:20:00' }, expectedPeriodEnd: billing.current_period_end }]])
  })

  it('clears the subscription and explains conflicts from another tab', async () => {
    const save = vi.fn(async () => { throw new ApiError('subscription billing changed', 409, 'subscription_billing_conflict') })
    await render(billedSelection(), save)
    await act(async () => document.querySelector<HTMLButtonElement>('[data-credential-subscription-clear]')!.click())
    await act(async () => button('save').click())
    expect(save.mock.calls).toEqual([[{ field: 'subscription_billing', value: null }]])
    expect(useNotificationStore.getState().toasts[0]?.message).toContain('credentials_subscription_billing_conflict')
  })

  it('keeps deleted credentials read-only', async () => {
    await render(billedSelection({ is_deleted: true }), vi.fn(async () => undefined))
    expect(editor()!.disabled).toBe(true)
  })
})
