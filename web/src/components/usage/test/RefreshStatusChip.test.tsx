import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import i18n, { SUPPORTED_LANGUAGES } from '@/i18n'
import { ApiError } from '@/lib/api'
import { RefreshStatusChip, resolveRefreshStatus } from '../RefreshStatusChip'

describe('refresh feedback', () => {
  it('uses the same state for any failed read and skips authentication redirects', () => {
    expect(resolveRefreshStatus(['', undefined])).toBeNull()
    expect(resolveRefreshStatus(['AUTH_REQUIRED', new ApiError('expired', 401)])).toBeNull()
    expect(resolveRefreshStatus(['offline'])).toBe('failed')
    expect(resolveRefreshStatus(['', 'offline'])).toBe('failed')
    expect(resolveRefreshStatus([new ApiError('unavailable', 503)])).toBe('failed')
  })

  it('prioritizes recalculation regardless of which request failed first', () => {
    expect(resolveRefreshStatus(['COSTS_BUSY', 'offline'])).toBe('busy')
    expect(resolveRefreshStatus(['offline', 'COSTS_BUSY'])).toBe('busy')
  })

  it.each(SUPPORTED_LANGUAGES)('uses the short label without a timestamp in %s', async (language) => {
    await i18n.changeLanguage(language)
    const html = renderToStaticMarkup(<RefreshStatusChip status="failed" />)
    expect(html).toContain('data-tone="warning"')
    expect(html).toContain(`>${i18n.t('notification.refresh_failed')}</span>`)
  })
})
