// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { fetchQuotaAutoRefreshSettings, updateQuotaAutoRefreshSettings } from '@/lib/api'
import { QuotaAutoRefreshSettingsModal } from '../QuotaAutoRefreshSettingsModal'
import { useNotificationStore } from '@/stores'

vi.mock('@/lib/api', async (original) => ({
  ...await original<typeof import('@/lib/api')>(),
  fetchQuotaAutoRefreshSettings: vi.fn(),
  updateQuotaAutoRefreshSettings: vi.fn(),
}))
const translate = (key: string) => key
vi.mock('react-i18next', async (original) => ({
  ...await original<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: translate }),
}))
globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('cannot overwrite the saved schedule when it failed to load, and reads it again on reopening', async () => {
  vi.mocked(fetchQuotaAutoRefreshSettings)
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ enabled: true, schedule: { unit: 'minute', value: 23 } })
  const node = document.createElement('div')
  document.body.appendChild(node)
  const root = createRoot(node)
  try {
    const render = (open: boolean) => act(async () => root.render(<QuotaAutoRefreshSettingsModal open={open} onClose={() => undefined} />))
    const save = () => document.querySelector<HTMLButtonElement>('button[aria-label="usage_stats.credentials_auto_refresh_save"]')
    await render(true)
    expect(document.querySelector('[data-load-failure]')?.textContent).toBe('common.data_unavailable')
    expect(document.querySelector('[role="switch"], input')).toBeNull()
    expect(useNotificationStore.getState().toasts).toMatchObject([{ kind: 'error', message: 'usage_stats.credentials_auto_refresh_load_failed' }])
    await act(async () => save()?.click())
    expect(updateQuotaAutoRefreshSettings).not.toHaveBeenCalled()

    await render(false)
    await render(true)
    expect(document.querySelector('[data-load-failure]')).toBeNull()
    expect(document.querySelector<HTMLInputElement>('input[type="number"]')?.value).toBe('23')
    expect(save()?.disabled).toBe(false)
    expect(useNotificationStore.getState().toasts).toEqual([])
  } finally {
    await act(async () => root.unmount())
    node.remove()
    vi.clearAllMocks()
  }
})
