import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiError, importUsageEvents } from '../api'
import type { UsageEventsImportResponse } from '../types'

const importResponse: UsageEventsImportResponse = {
  total_rows: 10,
  imported_count: 8,
  skipped_count: 2,
  skipped_rows: [{ row: 3, reason: 'duplicate' }, { row: 9, reason: 'future_time' }],
}

describe('importUsageEvents API', () => {
  beforeEach(() => vi.stubGlobal('window', { __APP_BASE_PATH__: '/keeper/' }))
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('submits multipart FormData with file and selected association IDs without manual Content-Type', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json(importResponse))
    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'events.csv', { type: 'text/csv' })
    const signal = new AbortController().signal

    const result = await importUsageEvents({ file, identityId: 'id-42', apiKeyId: 'key-7' }, signal)

    expect(result).toEqual(importResponse)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [rawURL, init] = fetchMock.mock.calls[0]
    expect(new URL(String(rawURL), 'http://localhost').pathname).toBe('/keeper/api/v1/usage/events/import')
    expect(init).toMatchObject({ method: 'POST', credentials: 'include', signal })

    const headers = new Headers(init?.headers)
    expect(headers.get('X-CPA-Usage-Keeper-Request')).toBe('fetch')
    expect(headers.get('Content-Type')).toBeNull()

    expect(init?.body).toBeInstanceOf(FormData)
    const formData = init?.body as FormData
    expect(formData.get('file')).toBeInstanceOf(File)
    expect((formData.get('file') as File).name).toBe('events.csv')
    expect(formData.get('identity_id')).toBe('id-42')
    expect(formData.get('api_key_id')).toBe('key-7')
  })

  it.each([
    [413, 'file_too_large', 'File too large'],
    [400, 'invalid_file', 'Invalid file'],
    [400, 'missing_headers', 'Missing headers'],
    [400, 'invalid_target', 'Invalid target'],
    [400, 'row_limit_exceeded', 'Row limit exceeded'],
    [409, 'import_busy', 'Import already running'],
    [503, 'costs_busy', 'Costs recalculation running'],
  ] as const)('preserves %i error code %s in ApiError', async (status, code, message) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(Response.json({ code, message }, { status }))
    const file = new File(['data'], 'events.csv')

    await expect(importUsageEvents({ file, identityId: '1', apiKeyId: '2' })).rejects.toMatchObject({
      name: 'ApiError',
      status,
      code,
      message,
    } satisfies Partial<ApiError>)
  })

  it('forwards AbortSignal cancellation without wrapping AbortError', async () => {
    const controller = new AbortController()
    controller.abort()
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async (_url, init) => {
      expect(init?.signal).toBe(controller.signal)
      throw new DOMException('aborted', 'AbortError')
    })

    await expect(importUsageEvents({ file: new File(['a'], 'a.csv'), identityId: '1', apiKeyId: '2' }, controller.signal)).rejects.toMatchObject({
      name: 'AbortError',
    })
  })
})
