// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { ApiError, fetchUsageSessions } from '../api';

afterEach(() => { vi.restoreAllMocks(); delete window.__APP_BASE_PATH__; });

it('uses only range, caller and opaque cursor through the authenticated API client', async () => {
  window.__APP_BASE_PATH__ = '/keeper';
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ sessions: [], total_count: 0, has_more: false, data_time: '2026-11-10T00:00:00Z' }));
  const signal = new AbortController().signal;
  await fetchUsageSessions({ range: 'custom', unit: 'day', start: '2026-11-01', end: '2026-11-10' }, { apiKeyId: '9007199254740993', cursor: 'cursor+opaque/=', signal });
  const [input, init] = fetch.mock.calls[0];
  const url = new URL(String(input), 'https://keeper.test');
  expect(url.pathname).toBe('/keeper/api/v1/usage/sessions');
  expect(Object.fromEntries(url.searchParams)).toEqual({ range: 'custom', unit: 'day', start: '2026-11-01', end: '2026-11-10', api_key_id: '9007199254740993', cursor: 'cursor+opaque/=' });
  expect(init?.signal).toBe(signal);
  expect(init?.credentials).toBe('include');
  expect(init?.cache).toBe('no-store');
});

it('preserves real error semantics and normalizes the existing 1d range without pagination knobs', async () => {
  const fetch = vi.spyOn(globalThis, 'fetch').mockResolvedValue(Response.json({ error: 'database query failed' }, { status: 500 }));
  await expect(fetchUsageSessions({ range: '1d' })).rejects.toBeInstanceOf(ApiError);
  const url = new URL(String(fetch.mock.calls[0][0]), 'https://keeper.test');
  expect(Object.fromEntries(url.searchParams)).toEqual({ range: 'today' });
});
