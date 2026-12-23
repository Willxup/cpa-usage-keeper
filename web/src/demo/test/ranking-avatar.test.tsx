// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { RankingAvatar } from '@/components/usage/ranking/RankingAvatar'
import * as api from '@/lib/api'

globalThis.IS_REACT_ACT_ENVIRONMENT = true

it('loads the demo fallback avatar through apiFetch and renders its blob URL', async () => {
  vi.stubEnv('MODE', 'demo')
  const fetch = vi.spyOn(api, 'apiFetch').mockResolvedValue(new Response(Uint8Array.of(128), { headers: { 'Content-Type': 'image/webp' } }))
  vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:demo-avatar')
  const host = document.createElement('div')
  const root = createRoot(host)
  try {
    await act(async () => root.render(<RankingAvatar path="images/001.webp" size={32} />))
    expect(fetch).toHaveBeenCalledWith(api.apiPath('/ranking/avatars/images/001.webp'), expect.objectContaining({ signal: expect.anything() }))
    expect(host.querySelector('img')?.getAttribute('src')).toBe('blob:demo-avatar')
  } finally {
    await act(async () => root.unmount())
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  }
})
