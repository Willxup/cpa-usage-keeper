import { describe, expect, it } from 'vitest'
import { cacheWriteTierDuration, cacheWriteTierLabels } from '../cacheWriteTier'

describe('cacheWriteTier', () => {
  it('maps claude style to 5m / 1h and openai style to 30m / 12h', () => {
    expect(cacheWriteTierLabels('claude')).toEqual({ short: '5m', long: '1h' })
    expect(cacheWriteTierLabels('openai')).toEqual({ short: '30m', long: '12h' })
  })

  it('resolves individual tier duration labels for both styles', () => {
    expect(cacheWriteTierDuration('claude', 'short')).toBe('5m')
    expect(cacheWriteTierDuration('claude', 'long')).toBe('1h')
    expect(cacheWriteTierDuration('openai', 'short')).toBe('30m')
    expect(cacheWriteTierDuration('openai', 'long')).toBe('12h')
  })
})
