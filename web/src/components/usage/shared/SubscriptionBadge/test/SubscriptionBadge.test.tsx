import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'
import i18n from '@/i18n'
import { resolveSubscriptionBadge, SubscriptionBadge } from '..'

describe('shared SubscriptionBadge', () => {
  it.each([
    ['codex', 'go', 'Go'],
    ['codex', 'plus', 'Plus'],
    ['codex', 'team', 'Team'],
    ['codex', 'business', 'Business'],
    ['codex', 'pro-10x', 'Pro 10x'],
    ['codex', 'pro-20x', 'Pro 20x'],
    ['codex', 'pro-50x', 'Pro 50x'],
    ['claude', 'pro', 'Pro'],
    ['claude', 'team', 'Team'],
    ['claude', 'max', 'Max'],
    ['claude', 'max-5x', 'Max'],
    ['claude', 'max-20x', 'Ultra'],
    ['antigravity', 'pro', 'Pro'],
    ['antigravity', 'ultra-lite', 'Ultra 5x'],
    ['antigravity', 'ultra', 'Ultra 20x'],
  ] as const)('renders animated premium badge for paid plan %s / %s as %s', async (provider, plan, expectedLabel) => {
    await i18n.changeLanguage('en')
    const model = resolveSubscriptionBadge({ provider, plan })
    expect(model).toBeDefined()
    const html = renderToStaticMarkup(createElement(SubscriptionBadge, { model: model! }))
    expect(html.replace(/<[^>]+>/g, '')).toBe(expectedLabel)
    expect(html).toMatch(/credentialPlanBadgeFlow[^>]+aria-hidden="true"/)
    expect(html).toMatch(/credentialPlanBadgeCorona[^>]+aria-hidden="true"/)
  })

  it('merges custom className without dropping base badge presentation', async () => {
    await i18n.changeLanguage('en')
    const model = resolveSubscriptionBadge({ provider: 'codex', plan: 'plus' })!
    const html = renderToStaticMarkup(createElement(SubscriptionBadge, { model, className: 'custom-slot' }))
    expect(html).toContain('custom-slot')
    expect(html).toContain('credentialPlanBadgePlus')
  })
})
