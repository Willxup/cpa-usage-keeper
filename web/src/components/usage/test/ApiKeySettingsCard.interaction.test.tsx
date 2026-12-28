// @vitest-environment happy-dom

import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CpaApiKeySettingsItem } from '@/lib/types'
import { ApiKeySettingsCard } from '../ApiKeySettingsCard'
import { useNotificationStore } from '@/stores'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

const translations: Record<string, string> = {
  'common.save': 'Save',
  'common.cancel': 'Cancel',
  'common.close': 'Close',
  'usage_stats.credentials_alias_save': 'Save alias',
  'usage_stats.credentials_alias_cancel': 'Cancel alias edit',
  'usage_stats.credentials_alias_saving': 'Saving alias',
  'usage_stats.api_key_settings_edit_alias': 'Edit alias',
  'usage_stats.api_key_settings_plugin_identity': 'Third-party Identity #{{id}}',
  'usage_stats.api_key_settings_plugin': 'Third-party',
  'usage_stats.api_key_settings_native': 'Native',
  'usage_stats.api_key_settings_hide_key': 'Hide API key',
  'usage_stats.api_key_settings_title': 'API Key Settings',
  'usage_stats.api_key_settings_alias': 'Alias',
  'usage_stats.api_key_settings_show_key': 'Show API key',
  'usage_stats.api_key_settings_copy': 'Copy',
  'usage_stats.api_key_settings_copied': 'Copied',
  'usage_stats.api_key_settings_copy_failed': 'Unable to copy API Key.',
  'usage_stats.api_key_settings_alias_save_failed': 'Unable to save alias.',
}

vi.mock('react-i18next', () => ({
  initReactI18next: { type: '3rdParty', init: () => undefined },
  useTranslation: () => ({
    t: (key: string, values?: Record<string, string>) => (translations[key] ?? key).replace('{{id}}', values?.id ?? ''),
  }),
}))

const apiKey: CpaApiKeySettingsItem = {
  sourceType: 'native',
  accessProvider: '',
  id: '9007199254740993',
  apiKey: 'sk-alpha123456',
  keyAlias: 'Primary',
  displayKey: 'sk-*********123456',
  label: 'Primary',
  lastSyncedAt: '2026-05-13T00:00:00Z',
}
const longAlias = 'Production API key for a very long customer and application name that exceeds the card width'
const longApiKey: CpaApiKeySettingsItem = {
  ...apiKey,
  apiKey: `sk-${'abcdefghijklmnopqrstuvwxyz'.repeat(4)}123456`,
  keyAlias: longAlias,
  label: longAlias,
}

function ApiKeySettingsSavingHarness({ items, save }: {
  items: CpaApiKeySettingsItem[]
  save: (id: string, alias: string) => Promise<CpaApiKeySettingsItem>
}) {
  const [apiKeys, setApiKeys] = useState(items)
  const [savingId, setSavingId] = useState<string | null>(null)
  const handleSaveAlias = async (id: string, alias: string) => {
    setSavingId(id)
    try {
      const updated = await save(id, alias)
      setApiKeys((current) => current.map((item) => item.id === updated.id ? { ...item, ...updated } : item))
    } finally {
      setSavingId(null)
    }
  }
  return <ApiKeySettingsCard apiKeys={apiKeys} savingId={savingId} onSaveAlias={handleSaveAlias} />
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise
    reject = rejectPromise
  })
  return { promise, resolve, reject }
}

describe('ApiKeySettingsCard interactions', () => {
  let container: HTMLDivElement
  let root: Root
  let clipboardDescriptor: PropertyDescriptor | undefined
  let execCommandDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    useNotificationStore.getState().clear()
    clipboardDescriptor = Object.getOwnPropertyDescriptor(globalThis.navigator, 'clipboard')
    execCommandDescriptor = Object.getOwnPropertyDescriptor(document, 'execCommand')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    if (clipboardDescriptor) {
      Object.defineProperty(globalThis.navigator, 'clipboard', clipboardDescriptor)
    } else {
      delete (globalThis.navigator as Navigator & { clipboard?: Clipboard }).clipboard
    }
    if (execCommandDescriptor) {
      Object.defineProperty(document, 'execCommand', execCommandDescriptor)
    } else {
      delete (document as Document & { execCommand?: (command: string) => boolean }).execCommand
    }
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  const renderCard = async (items = [apiKey], onSaveAlias: (id: string, alias: string) => void | Promise<void> = () => undefined) => {
    await act(async () => {
      root.render(
        <ApiKeySettingsCard
          apiKeys={items}
          onSaveAlias={onSaveAlias}
        />,
      )
    })
  }

  const renderSavingHarness = async (items: CpaApiKeySettingsItem[], save: (id: string, alias: string) => Promise<CpaApiKeySettingsItem>) => {
    await act(async () => root.render(<ApiKeySettingsSavingHarness items={items} save={save} />))
  }

  const mockClipboard = (writeText: (value: string) => Promise<void>) => {
    Object.defineProperty(globalThis.navigator, 'clipboard', { configurable: true, value: { writeText } })
  }
  const mockLegacyCopy = (execCommand: (command: string) => boolean) => {
    Object.defineProperty(document, 'execCommand', { configurable: true, value: execCommand })
  }
  const button = (label: string) => {
    const element = container.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)
    expect(element).not.toBeNull()
    return element!
  }
  const click = async (element: HTMLElement) => {
    await act(async () => { element.click(); await Promise.resolve() })
  }
  const textElements = (text: string) => Array.from(container.querySelectorAll<HTMLSpanElement>('span'))
    .filter((element) => element.children.length === 0 && element.textContent === text)
  const textElement = (text: string) => {
    const elements = textElements(text)
    expect(elements).toHaveLength(1)
    return elements[0]
  }
  const expectNoTextTooltip = async (element: HTMLElement) => {
    expect(element.closest('[title]')).toBeNull()
    await act(async () => element.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull()
    await act(async () => element.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })))
    await act(async () => element.focus())
    expect(document.activeElement).toBe(element)
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull()
    await act(async () => element.blur())
  }

  it('copies the raw key and resets the accessible success label', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(async () => undefined)
    mockClipboard(writeText)
    await renderCard()

    const copyButton = button('Copy')
    expect(container.textContent).toContain(apiKey.displayKey)
    expect(container.textContent).not.toContain(apiKey.apiKey)

    await click(copyButton)

    expect(writeText).toHaveBeenCalledWith(apiKey.apiKey)
    // 图标已变为对勾，不再另弹提示。
    expect(useNotificationStore.getState().toasts).toEqual([])
    button('Copied')

    await act(async () => vi.advanceTimersByTime(1600))
    expect(container.querySelector('button[aria-label="Copy"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Copied"]')).toBeNull()
  })

  it.each([true, false])('restores the current control after legacy copy, success: %s', async (success) => {
    mockClipboard(async () => { throw new Error('blocked') })
    mockLegacyCopy(() => success)
    await renderCard()
    const copyButton = button('Copy')
    await act(async () => { copyButton.focus(); copyButton.click(); await Promise.resolve() })
    expect(document.activeElement).toBe(copyButton)
    expect(document.querySelector('textarea')).toBeNull()
  })

  it('keeps the copy action available when both copy paths fail', async () => {
    const writeText = vi.fn(async () => { throw new Error('blocked') })
    const execCommand = vi.fn(() => false)
    mockClipboard(writeText)
    mockLegacyCopy(execCommand)
    await renderCard()

    const copyButton = button('Copy')

    await click(copyButton)

    expect(writeText).toHaveBeenCalledWith(apiKey.apiKey)
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'Unable to copy API Key.' }])
    expect(container.querySelector('button[aria-label="Copy"]')).not.toBeNull()
    expect(container.querySelector('button[aria-label="Copied"]')).toBeNull()
  })

  const pluginKey: CpaApiKeySettingsItem = {
    id: '7', sourceType: 'plugin', accessProvider: 'plugin:external-plugin:auth-provider',
    keyAlias: '', displayKey: 'Third-party Identity #7', label: 'Third-party Identity #7', lastSyncedAt: null,
    apiKey: 'private-principal-that-must-never-render',
  }
  const changeAlias = async (input: HTMLInputElement, value: string) => {
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
  }
  it('keeps the permission form mounted through a slow load, failure and retry', async () => {
    const first = deferred<Response>()
    const retry = deferred<Response>()
    const fetch = vi.spyOn(globalThis, 'fetch').mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
    await renderCard()
    const action = (label: string) => [...document.querySelectorAll('button')].find(el => el.textContent === label)!
    await click(action('usage_stats.key_access'))
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    const search = dialog.querySelector<HTMLInputElement>('input[type="search"]')!
    expect(dialog.textContent).toContain('usage_stats.key_access_title')
    expect(dialog.textContent).toContain('usage_stats.key_access_detail_hint')
    expect(dialog.textContent).toContain('usage_stats.key_access_refresh_hint')
    expect(dialog.querySelector('input[type="checkbox"]')).toBeNull()
    expect(search.disabled).toBe(true)
    expect(action('usage_stats.key_access_select').disabled).toBe(true)
    expect(action('Save').disabled).toBe(true)
    expect(action('Cancel').disabled).toBe(false)
    expect(dialog.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(dialog.textContent).not.toContain('usage_stats.key_access_empty')
    await act(async () => first.resolve(Response.json({}, { status: 500 })))
    expect(dialog.textContent).not.toContain('usage_stats.key_access_load_failed')
    expect(dialog.textContent).toContain('common.data_unavailable')
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'usage_stats.key_access_load_failed', action: { label: 'common.retry' } }])
    expect(search.isConnected).toBe(true)
    await act(async () => useNotificationStore.getState().toasts[0].action!.onClick())
    expect(useNotificationStore.getState().toasts).toHaveLength(0)
    expect(dialog.querySelector('[data-load-failure]')).toBeNull()
    expect(search.disabled).toBe(true)
    const access = { identityIds: [], canViewDetail: false, canRefreshQuota: false }
    await act(async () => retry.resolve(Response.json({ access, options: [] })))
    expect(dialog.querySelectorAll('input[type="checkbox"]:disabled')).toHaveLength(2)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(dialog.querySelector('input[type="search"]')).toBe(search)
    expect(search.disabled).toBe(false)
    expect(dialog.textContent).toContain('usage_stats.key_access_empty')
    expect(dialog.querySelector('[aria-busy="true"]')).toBeNull()
  })

  it('keeps the permission draft when Escape dismisses an IME candidate in search', async () => {
    const options = [{ id: '1', name: 'one', displayName: 'one', type: 'codex' }]
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ access: { identityIds: [], canViewDetail: false, canRefreshQuota: false }, options }))
    await renderCard()
    await click([...container.querySelectorAll('button')].find(button => button.textContent === 'usage_stats.key_access')!)
    const input = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
    const choice = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="checkbox"]')!
    await click(choice)
    input.focus()
    for (const ime of [{ isComposing: true }, { keyCode: 229 }]) {
      await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, ...ime })) })
      expect(input.isConnected && choice.checked).toBe(true)
    }
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(input.isConnected).toBe(false)
  })

  it('preserves hidden selections, only grants visible search results and skips plugins', async () => {
    const access = { identityIds: ['1'], canViewDetail: false, canRefreshQuota: false }
    const options = ['one', 'two', 'three'].map((name, i) => ({ id: String(i + 1), name, displayName: name, accountHash: `hash-${name}`, type: 'codex', disabled: i === 1 }))
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ access, options })).mockResolvedValueOnce(new Response(null, { status: 204 }))
    await renderCard([apiKey, pluginKey])
    const controls = (text: string) => [...document.querySelectorAll('button')].filter(el => el.textContent === text)
    const open = controls('usage_stats.key_access')
    expect(open).toHaveLength(1)
    await click(open[0])
    const search = document.querySelector<HTMLInputElement>('[role="dialog"] input[type="search"]')!
    const actions = document.querySelectorAll<HTMLButtonElement>('[role="dialog"] fieldset button')
    expect(actions).toHaveLength(1)
    const toggle = actions[0]
    await changeAlias(search, 'missing')
    expect(toggle.disabled).toBe(true)
    await changeAlias(search, 'two')
    expect(toggle.textContent).toBe('usage_stats.key_access_select')
    await click(toggle)
    expect(toggle.textContent).toBe('usage_stats.key_access_unselect')
    await click(toggle)
    await changeAlias(search, '')
    expect(document.querySelectorAll('[role="dialog"] input:checked')).toHaveLength(1)
    await changeAlias(search, 'two')
    await click(toggle)
    await changeAlias(search, '')
    expect(toggle.textContent).toBe('usage_stats.key_access_select')
    expect(document.querySelectorAll('[role="dialog"] input:checked')).toHaveLength(2)
    await click(document.querySelector<HTMLInputElement>('[aria-label="usage_stats.key_access_allow_refresh"]')!)
    await click(controls('Save')[0])
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ expected: access, access: { ...access, identityIds: ['1', '2'], canRefreshQuota: true },
      expectedAccounts: { '2': { name: 'two', accountHash: 'hash-two' } } })
    fetch.mockRestore()
  })

  it('turns off both permissions on deselect all and preserves the draft on a conflict', async () => {
    const access = { identityIds: ['1'], canViewDetail: true, canRefreshQuota: true }
    const options = [{ id: '1', name: 'main', displayName: 'primary', type: 'codex', disabled: false }]
    const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ access, options })).mockResolvedValueOnce(Response.json({}, { status: 409 }))
    await renderCard()
    const action = (text: string) => [...document.querySelectorAll('button')].find(el => el.textContent === text)!
    await click(action('usage_stats.key_access'))
    const switches = [...document.querySelectorAll<HTMLInputElement>('input[aria-label^="usage_stats.key_access_allow_"]')]
    expect(switches).toHaveLength(2)
    expect(switches.every(el => el.checked && !el.disabled)).toBe(true)
    await click(action('usage_stats.key_access_unselect'))
    expect(action('usage_stats.key_access_select').disabled).toBe(false)
    expect(switches.every(el => !el.checked && el.disabled)).toBe(true)
    await click(action('Save'))
    expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({ expected: access, access: { identityIds: [], canViewDetail: false, canRefreshQuota: false }, expectedAccounts: {} })
    expect(document.querySelector('[role="dialog"] [role="alert"]')).toBeNull()
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'usage_stats.key_access_conflict' }])
    expect(switches.every(el => !el.checked && el.disabled)).toBe(true)
    fetch.mockRestore()
  })

  const openPluginEditor = async () => {
    const opener = button('Edit alias')
    await act(async () => { opener.focus(); opener.click() })
    const input = container.querySelector<HTMLInputElement>('li input[aria-label="Alias"]')!
    return { opener, input }
  }

  it('does not show a tooltip for a long native alias and still allows renaming', async () => {
    const save = vi.fn(async () => undefined)
    await renderCard([longApiKey], save)

    await expectNoTextTooltip(textElement(longAlias))
    const editButton = button('Edit alias')
    expect(editButton.title).toBe('Edit alias')
    await click(editButton)
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    const input = container.querySelector<HTMLInputElement>('li input[aria-label="Alias"]')!
    expect(input.value).toBe(longAlias)
    expect([input.selectionStart, input.selectionEnd]).toEqual([0, longAlias.length])
    expect(button('Save alias').disabled).toBe(true)
    await changeAlias(input, 'Renamed key')
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(save).toHaveBeenCalledExactlyOnceWith(longApiKey.id, 'Renamed key')
    expect(document.querySelector('[role="dialog"]')).toBeNull()
    expect(document.activeElement).toBe(editButton)
  })

  it('does not show a tooltip for a masked or revealed long key and still toggles and copies it', async () => {
    const writeText = vi.fn(async () => undefined)
    mockClipboard(writeText)
    await renderCard([longApiKey])

    expect(container.textContent).not.toContain(longApiKey.apiKey)
    await expectNoTextTooltip(textElement(longApiKey.displayKey))
    await click(button('Copy'))
    expect(writeText).toHaveBeenNthCalledWith(1, longApiKey.apiKey)

    await click(button('Show API key'))
    expect(button('Hide API key').getAttribute('aria-pressed')).toBe('true')
    expect(container.textContent).not.toContain(longApiKey.displayKey)
    await expectNoTextTooltip(textElement(longAlias))
    await expectNoTextTooltip(textElement(longApiKey.apiKey!))
    await click(button('Copied'))
    expect(writeText).toHaveBeenNthCalledWith(2, longApiKey.apiKey)
    expect(writeText).toHaveBeenCalledTimes(2)

    await click(button('Hide API key'))
    expect(button('Show API key').getAttribute('aria-pressed')).toBe('false')
    expect(container.textContent).not.toContain(longApiKey.apiKey)
    await expectNoTextTooltip(textElement(longAlias))
    await expectNoTextTooltip(textElement(longApiKey.displayKey))
  })

  it('masks a revealed key and removes reveal and copy when plaintext is hidden', async () => {
    const save = vi.fn(async () => undefined)
    await renderCard([apiKey], save)
    await click(button('Show API key'))
    expect(container.textContent).toContain(apiKey.apiKey)

    await act(async () => root.render(<ApiKeySettingsCard apiKeys={[apiKey]} hideApiKeyPlaintext onSaveAlias={save} />))

    expect(container.textContent).toContain(apiKey.displayKey)
    expect(container.innerHTML).not.toContain(apiKey.apiKey)
    expect(container.querySelector('button[aria-label="Show API key"], button[aria-label="Hide API key"], button[aria-label="Copy"]')).toBeNull()
    await click(button('Edit alias'))
    expect(container.querySelector('li input')).toHaveProperty('value', apiKey.keyAlias)
  })

  it('does not show a tooltip when the masked key is also used as the native name', async () => {
    await renderCard([{ ...longApiKey, keyAlias: '', label: longApiKey.displayKey }])
    const maskedTexts = textElements(longApiKey.displayKey)
    expect(maskedTexts).toHaveLength(2)
    for (const text of maskedTexts) await expectNoTextTooltip(text)
  })

  it('does not show a tooltip for a third-party name or identity while keeping the source tooltip', async () => {
    await renderCard([{ ...pluginKey, keyAlias: longAlias, label: longAlias }])
    await expectNoTextTooltip(textElement(longAlias))
    await expectNoTextTooltip(textElement('Third-party Identity #7'))

    const source = textElement('external-plugin:auth-provider')
    await act(async () => source.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(document.body.querySelector('[role="tooltip"]')?.textContent).toBe('external-plugin:auth-provider')
    await act(async () => source.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })))
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull()
  })

  it('keeps third-party cards limited to alias editing and shows the complete safe source in a portal tooltip', async () => {
    await renderCard([pluginKey])
    expect(container.querySelectorAll('li button')).toHaveLength(1)
    expect(container.querySelector('li input')).toBeNull()
    expect(container.textContent).toContain('Third-party Identity #7')
    expect(container.textContent).not.toContain(pluginKey.apiKey)
    const source = Array.from(container.querySelectorAll<HTMLSpanElement>('span[tabindex="0"]')).find((el) => el.textContent === 'external-plugin:auth-provider')!
    await act(async () => source.focus())
    expect(document.querySelector('[role="tooltip"]')?.textContent).toBe('external-plugin:auth-provider')
    expect(document.querySelector('[role="tooltip"]')?.textContent).not.toContain(pluginKey.apiKey)
    expect(container.querySelector('[title="external-plugin:auth-provider"]')).toBeNull()
  })

  it('combines source and alias search without matching raw secrets', async () => {
    await renderCard([apiKey, pluginKey])
    const input = container.querySelector<HTMLInputElement>('input[type="search"]')!
    await changeAlias(input, apiKey.apiKey!)
    expect(container.querySelectorAll('li')).toHaveLength(0)
    await changeAlias(input, apiKey.displayKey)
    expect(container.querySelectorAll('li')).toHaveLength(1)
    await click(Array.from(container.querySelectorAll('button')).find(el => el.textContent === 'Third-party')!)
    expect(container.querySelectorAll('li')).toHaveLength(0)
    await changeAlias(input, 'external-plugin')
    expect(container.querySelector('li')?.textContent).toContain('Third-party Identity #7')
  })

  it('reveals native keys independently and never places a revealed raw key in a tooltip', async () => {
    const second = { ...apiKey, id: 'second', apiKey: 'sk-second654321' }
    await renderCard([apiKey, second, pluginKey])
    const toggles = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Show API key"]')
    expect(toggles).toHaveLength(2)
    await act(async () => toggles[0].click())
    expect(container.textContent).toContain(apiKey.apiKey)
    expect(container.textContent).not.toContain(second.apiKey)
    expect(container.textContent).not.toContain(pluginKey.apiKey)
    const raw = Array.from(container.querySelectorAll('span')).find((el) => el.textContent === apiKey.apiKey)!
    await act(async () => raw.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })))
    expect(document.querySelector('[role="tooltip"]')?.textContent ?? '').not.toContain(apiKey.apiKey)
    await act(async () => container.querySelector<HTMLButtonElement>('button[aria-label="Hide API key"]')!.click())
    expect(container.textContent).not.toContain(apiKey.apiKey)
  })

  it('opens the shared pencil editor with only alias, ignores IME Enter, and saves a trimmed alias on Enter', async () => {
    const save = vi.fn(async () => undefined)
    await renderCard([pluginKey], save)
    const { opener, input } = await openPluginEditor()
    expect(input.maxLength).toBe(128)
    expect(container.querySelectorAll('li input')).toHaveLength(1)
    expect(save).not.toHaveBeenCalled()
    await changeAlias(input, '  External team  ')
    await act(async () => {
      input.focus()
      input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, isComposing: true }))
    })
    expect(save).not.toHaveBeenCalled()
    expect(input.isConnected).toBe(true)
    await act(async () => {
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(save).toHaveBeenCalledExactlyOnceWith('7', 'External team')
    expect(input.isConnected).toBe(false)
    expect(document.activeElement).toBe(opener)
  })

  it('restores focus to the edited card after an alias save is pending and succeeds', async () => {
    const pending = deferred<CpaApiKeySettingsItem>()
    const save = vi.fn(() => pending.promise)
    await renderSavingHarness([pluginKey, apiKey], save)
    const opener = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Edit alias"]')[1]
    await act(async () => { opener.focus(); opener.click() })
    const input = container.querySelector<HTMLInputElement>('li input[aria-label="Alias"]')!
    await changeAlias(input, 'Renamed native key')
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))

    expect(save).toHaveBeenCalledExactlyOnceWith(apiKey.id, 'Renamed native key')
    expect(input.disabled).toBe(true)
    const saveButton = button('Saving alias')
    const cancelButton = button('Cancel alias edit')
    expect(saveButton.disabled).toBe(true)
    expect(cancelButton.disabled).toBe(true)
    expect(button('Edit alias').disabled).toBe(true)
    await act(async () => {
      saveButton.click()
      cancelButton.click()
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(input.isConnected).toBe(true)
    expect(save).toHaveBeenCalledTimes(1)
    const openerStayedConnected = opener.isConnected

    await act(async () => pending.resolve({ ...apiKey, keyAlias: 'Renamed native key', label: 'Renamed native key' }))

    expect(input.isConnected).toBe(false)
    expect(container.textContent).toContain('Renamed native key')
    expect(container.textContent).toContain('Third-party Identity #7')
    const editedCardButton = container.querySelectorAll<HTMLButtonElement>('button[aria-label="Edit alias"]')[1]
    expect(document.activeElement).toBe(editedCardButton)
    expect(editedCardButton).toBe(opener)
    expect(openerStayedConnected).toBe(true)
  })

  it('retains a failed pending alias draft and restores focus when Escape cancels it', async () => {
    const pending = deferred<CpaApiKeySettingsItem>()
    const save = vi.fn(() => pending.promise)
    await renderSavingHarness([pluginKey], save)
    const { opener, input } = await openPluginEditor()
    await changeAlias(input, 'Draft alias')
    await act(async () => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })))
    expect(save).toHaveBeenCalledExactlyOnceWith(pluginKey.id, 'Draft alias')
    expect(input.disabled).toBe(true)
    expect(document.querySelector('[role="alert"]')).toBeNull()
    const openerStayedConnected = opener.isConnected

    await act(async () => {
      pending.reject(new Error('save failed'))
      await pending.promise.catch(() => undefined)
    })

    expect(document.querySelector('[role="alert"]')).toBeNull()
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'Unable to save alias.' }])
    expect(input.disabled).toBe(false)
    expect(input.value).toBe('Draft alias')
    expect(input.isConnected).toBe(true)
    await act(async () => { input.focus(); input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(input.isConnected).toBe(false)
    expect(container.textContent).not.toContain('Draft alias')
    const currentButton = button('Edit alias')
    expect(document.activeElement).toBe(currentButton)
    expect(currentButton).toBe(opener)
    expect(openerStayedConnected).toBe(true)
  })

  it('does not open the alias editor while that card is saving', async () => {
    const save = vi.fn()
    const renderWithSavingId = async (savingId: string | null) => {
      await act(async () => root.render(<ApiKeySettingsCard apiKeys={[apiKey]} savingId={savingId} onSaveAlias={save} />))
    }
    await renderWithSavingId(apiKey.id)
    const opener = button('Edit alias')
    await click(opener)
    expect(container.querySelector('li input')).toBeNull()
    expect(save).not.toHaveBeenCalled()

    await renderWithSavingId(null)
    expect(button('Edit alias')).toBe(opener)
    await click(opener)
    expect(container.querySelector('li input')).not.toBeNull()
  })
})
