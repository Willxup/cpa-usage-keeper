// @vitest-environment happy-dom

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import React, { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import type { SubscriptionQuotaAnalysisResponse } from '@/lib/types'
import { SubscriptionQuotaValueCard } from '../SubscriptionQuotaValueCard'

const cardStyles = readFileSync(
  resolve(process.cwd(), 'src/components/usage/analysis/SubscriptionQuotaValueCard.module.scss'),
  'utf8',
).replace(/\r\n/g, '\n')

const styleRuleBlock = (selector: string) => {
  const start = cardStyles.indexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  const open = cardStyles.indexOf('{', start)
  const close = cardStyles.indexOf('\n}', open)
  expect(open).toBeGreaterThanOrEqual(0)
  expect(close).toBeGreaterThan(open)
  return cardStyles.slice(open + 1, close)
}

vi.mock('react-chartjs-2', () => ({
  Bar: () => <div />,
  Doughnut: () => <div />,
  Scatter: () => <div />,
}))

import { AnalysisPanel } from '../AnalysisPanel'
import { emptyAnalysis } from './analysisFixtures'

const dualAndSingleFixture = (overrides: Partial<SubscriptionQuotaAnalysisResponse> = {}): SubscriptionQuotaAnalysisResponse => ({
  generated_at: '2026-12-01T04:00:00Z',
  timezone: 'Asia/Shanghai',
  items: [
    {
      identity_id: '18',
      display_name: 'ag-ultra-main',
      provider: 'antigravity',
      subscription: {
        provider: 'antigravity',
        plan: 'ultra',
        tierId: 'g1-ultra-tier',
        tierName: 'Google AI Ultra',
      },
      pools: [
        {
          group_key: 'antigravity-gemini-models',
          group_label: 'Gemini',
          usage_ready: true,
          cost_stale: false,
          cost_incomplete: false,
          settled_points: 145,
          settled_tokens: 92_000_000,
          settled_cost_usd: 572.75,
          tokens_per_point: 634_482.76,
          cost_per_point_usd: 3.95,
          avg_used_percent: 68,
          current_used_percent: 34,
          cycles: [
            {
              id: 210,
              status: 'current',
              // UTC 2026-11-27T18:00:00Z = Asia/Shanghai 2026-11-28 02:00（验证 TZ=UTC 下严格按响应时区渲染 11/28）
              effective_started_at: '2026-11-27T18:00:00Z',
              effective_ended_at: '2026-12-04T18:00:00Z',
              reset_at: '2026-12-04T18:00:00Z',
              used_percent: 34,
              settled_points: 34,
              tokens_per_point: 640_000,
              cost_per_point_usd: 4.02,
              usage_ready: true,
              cost_stale: false,
              cost_incomplete: false,
            },
            {
              id: 209,
              status: 'completed',
              effective_started_at: '2026-11-20T18:00:00Z',
              effective_ended_at: '2026-11-27T18:00:00Z',
              reset_at: '2026-11-27T18:00:00Z',
              used_percent: 68,
              settled_points: 68,
              tokens_per_point: 620_000,
              cost_per_point_usd: 3.88,
              usage_ready: true,
              cost_stale: false,
              cost_incomplete: false,
            },
          ],
        },
        {
          group_key: 'antigravity-claude-and-gpt-models',
          group_label: 'Claude & GPT',
          usage_ready: true,
          cost_stale: false,
          cost_incomplete: true,
          settled_points: 90,
          settled_tokens: 45_000_000,
          settled_cost_usd: 256.5,
          tokens_per_point: 500_000,
          cost_per_point_usd: 2.85,
          avg_used_percent: 76,
          current_used_percent: 20,
          cycles: [
            {
              id: 211,
              status: 'completed',
              effective_started_at: '2026-11-20T18:00:00Z',
              effective_ended_at: '2026-11-27T18:00:00Z',
              reset_at: '2026-11-27T18:00:00Z',
              used_percent: 76,
              settled_points: 76,
              tokens_per_point: 500_000,
              cost_per_point_usd: 2.85,
              usage_ready: true,
              cost_stale: false,
              cost_incomplete: true,
            },
          ],
        },
      ],
    },
    {
      identity_id: '25',
      display_name: 'codex-pro-main',
      provider: 'codex',
      subscription: {
        provider: 'codex',
        plan: 'pro-20x',
      },
      pools: [
        {
          group_key: '',
          group_label: '',
          usage_ready: true,
          cost_stale: false,
          cost_incomplete: false,
          settled_points: 100,
          settled_tokens: 80_000_000,
          settled_cost_usd: 1320,
          tokens_per_point: 800_000,
          cost_per_point_usd: 13.2,
          avg_used_percent: 24,
          current_used_percent: 10,
          cycles: [
            {
              id: 301,
              status: 'completed',
              effective_started_at: '2026-11-21T01:00:00Z',
              effective_ended_at: '2026-11-28T01:00:00Z',
              reset_at: '2026-11-28T01:00:00Z',
              used_percent: 24,
              settled_points: 24,
              tokens_per_point: 800_000,
              cost_per_point_usd: 13.2,
              usage_ready: true,
              cost_stale: false,
              cost_incomplete: false,
            },
          ],
        },
      ],
    },
  ],
  ...overrides,
})

describe('SubscriptionQuotaValueCard', () => {
  let container: HTMLDivElement
  let root: Root

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('en')
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const renderCard = async (props: React.ComponentProps<typeof SubscriptionQuotaValueCard>) => {
    await act(async () => root.render(<SubscriptionQuotaValueCard {...props} />))
  }
  const activeTooltip = (trigger: HTMLElement) => {
    const describedBy = trigger.getAttribute('aria-describedby')
    return describedBy ? document.getElementById(describedBy) : null
  }

  it('renders Plan A 8-column rows with full ceiling, actual monthly value, and actual return without outer rings', async () => {
    await renderCard({ data: dualAndSingleFixture(), loading: false })

    // 顶部汇总栏：月费 $399.99、满额天花板 $8,667*、月均实际总价值 $3,475*、综合实际回本 ×8.7*
    expect(container.querySelector('[data-summary-metric="monthly-spend"]')?.textContent).toBe('$399.99')
    expect(container.querySelector('[data-summary-metric="full-monthly-value"]')?.textContent).toBe('$8,667*')
    expect(container.querySelector('[data-summary-metric="actual-monthly-value"]')?.textContent).toBe('$3,475*')
    expect(container.querySelector('[data-summary-metric="blended-return"]')?.textContent).toBe('×8.7*')
    expect(container.textContent).toContain('Model pricing not configured')

    // 标题帮助浮层仅使用纯行内 span 段落，不在 role="tooltip" 的 span 内嵌套 div/p
    const helpButton = container.querySelector<HTMLButtonElement>('[data-question-mark-help]')!
    const helpTooltip = document.getElementById(helpButton.getAttribute('aria-controls')!)!
    expect(helpTooltip.querySelectorAll('span')).toHaveLength(3)
    expect(helpTooltip.querySelector('div, p')).toBeNull()

    // 方案 A 固定 8 列单行结构，无旧 25%/50%/90% 档位列或数字外圈
    const headers = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent?.trim())
    expect(headers).toEqual([
      'Subscription Account',
      'Plan',
      'Value / 1%',
      '100% / wk',
      '100% / mo',
      'Avg Weekly Usage',
      'Actual / mo',
      'Actual Return',
    ])
    expect(container.querySelectorAll('tbody')).toHaveLength(1)
    expect(container.querySelectorAll('tbody tr')).toHaveLength(2)
    expect(container.querySelector('[data-tier]')).toBeNull()
    expect(container.querySelector('[data-active-tier]')).toBeNull()

    const agRow = container.querySelector<HTMLTableRowElement>('tbody tr[data-identity-id="18"]')!
    expect(agRow).not.toBeNull()
    const agCells = agRow.querySelectorAll('th, td')
    expect(agCells).toHaveLength(8)

    // 第 1 列账号名干净展示图标与账号名
    const agHeaderCell = agRow.querySelector('th')!
    expect(agHeaderCell.textContent).toBe('ag-ultra-main')
    // 账号图标与其他列表一样是 24px 圆形头像，直接放在单元格里，不再套方框。
    const agIcon = agHeaderCell.querySelector<HTMLElement>('[data-provider-brand-icon="antigravity"]')!
    expect(agIcon.getAttribute('data-provider-brand-icon-tone')).toBe('avatar')
    expect(agIcon.style.width).toBe('24px')
    expect(agIcon.parentElement?.querySelector(':scope > span:last-child')?.textContent).toBe('ag-ultra-main')

    // 第 2 列流光套餐徽章在上、$199.99/mo 月费在下
    const agPlanCell = agCells[1]
    expect(agPlanCell.textContent).toContain('Ultra 20x')
    expect(agPlanCell.textContent).toContain('$199.99/mo')
    expect(agPlanCell.innerHTML).toMatch(/credentialPlanBadgeFlow[^>]+aria-hidden="true"/)
    expect(agPlanCell.innerHTML).toMatch(/credentialPlanBadgeCorona[^>]+aria-hidden="true"/)

    // 第 3–5 列：每 1% 价值 ($6.80*)、满额/周 ($680*)、满额/月 ($2,947*)
    expect(agCells[2].textContent).toBe('$6.80*')
    expect(agRow.querySelector('[data-per-point-trigger="true"]')?.getAttribute('aria-label'))
      .toContain('Value / 1%: $6.80')
    expect(agCells[3].textContent).toBe('$680*')
    expect(agCells[4].textContent).toBe('$2,947*')

    // 第 6–8 列：价值加权平均周用量 (71%)、月均实际价值 ($2,103*)、实际回本 (×10.5*)
    expect(agCells[5].textContent).toBe('71%')
    expect(agRow.querySelector('[data-weekly-usage-trigger="true"]')?.getAttribute('aria-label'))
      .toBe('Avg Weekly Usage: 71%')
    expect(agCells[6].textContent).toBe('$2,103*')
    expect(agCells[7].querySelector('[data-cost-incomplete="true"]')).not.toBeNull()
    expect(agCells[7].textContent).toBe('×10.5*')

    const codexRow = container.querySelector<HTMLTableRowElement>('tbody tr[data-identity-id="25"]')!
    const codexCells = codexRow.querySelectorAll('th, td')
    expect(codexCells).toHaveLength(8)
    expect(codexRow.querySelector('[data-per-point-trigger="true"]')?.getAttribute('aria-label'))
      .toBe('Value / 1%: $13.20')
    expect(codexRow.querySelector('[data-weekly-usage-trigger="true"]')?.getAttribute('aria-label'))
      .toBe('Avg Weekly Usage: 24%')
    expect(codexCells[3].textContent).toBe('$1,320')
    expect(codexCells[4].textContent).toBe('$5,720')
    expect(codexCells[6].textContent).toBe('$1,373')
    expect(codexCells[7].textContent).toBe('×6.9')
  })

  it('states "used / 已用" once in the weekly usage tooltip header without repeating it on each cycle row across en and zh-CN', async () => {
    await renderCard({ data: dualAndSingleFixture({ timezone: 'Asia/Shanghai' }), loading: false })

    // 多池每 1% 价值 Tooltip：按 Gemini 与 Claude & GPT 分段列出小标题与无负号周期点数
    const agPerPointTrigger = container.querySelector<HTMLElement>('tr[data-identity-id="18"] [data-per-point-trigger="true"]')!
    await act(async () => {
      agPerPointTrigger.focus()
    })

    const perPointTooltip = activeTooltip(agPerPointTrigger)
    expect(perPointTooltip).not.toBeNull()
    expect(perPointTooltip!.textContent).toContain('ag-ultra-main')
    expect(perPointTooltip!.textContent).toContain('$6.80/1%*')
    const perPointSections = perPointTooltip!.querySelectorAll('[data-tooltip-pool-section]')
    expect(perPointSections).toHaveLength(2)
    expect(perPointSections[0].textContent).toContain('Gemini · $3.95/1%')
    expect(perPointSections[0].textContent).toContain('Settled 145% · 634.48K Token/1%')
    // UTC 2026-11-27T18:00:00Z -> Asia/Shanghai 11/28（非 UTC 的 11/27）
    expect(perPointSections[0].textContent).toContain('11/28 – 12/05')
    expect(perPointSections[0].textContent).toContain('11/21 – 11/28')
    expect(perPointSections[0].textContent).toContain('In progress')
    expect(perPointSections[0].textContent).toContain('Completed')
    expect(perPointSections[0].textContent).toContain('34%')
    expect(perPointSections[0].textContent).not.toContain('-34%')
    expect(perPointSections[0].textContent).toContain('$4.02')
    expect(perPointSections[0].textContent).toContain('640.00K Token/1%')
    expect(perPointSections[1].textContent).toContain('Claude & GPT · $2.85/1%*')
    expect(perPointSections[1].textContent).toContain('$2.85*')
    expect(perPointSections[1].textContent).toContain('Some models lack pricing')

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(activeTooltip(agPerPointTrigger)).toBeNull()

    // 多池周用量 Tooltip（英文）：顶部仅出现 1 次 "used"，各周期行仅保留纯百分比
    const agUsageTrigger = container.querySelector<HTMLElement>('tr[data-identity-id="18"] [data-weekly-usage-trigger="true"]')!
    await act(async () => {
      agUsageTrigger.focus()
    })
    const agUsageTooltip = activeTooltip(agUsageTrigger)
    expect(agUsageTooltip).not.toBeNull()
    expect(agUsageTooltip!.textContent).toContain('Avg weekly used: 71%')
    expect((agUsageTooltip!.textContent?.match(/used/gi) ?? [])).toHaveLength(1)
    const usageSections = agUsageTooltip!.querySelectorAll('[data-tooltip-pool-section]')
    expect(usageSections).toHaveLength(2)
    expect(usageSections[0].textContent).toContain('Gemini · 68%')
    expect(usageSections[0].textContent).toContain('11/28 – 12/05')
    const firstPoolRowValues = Array.from(usageSections[0].querySelectorAll('li')).map((li) => li.textContent)
    expect(firstPoolRowValues[0]).toContain('34%')
    expect(firstPoolRowValues[0]).not.toContain('used')

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })

    // 切换中文校验：单池与负偏移时区 America/Los_Angeles 下，「已用」同样只在顶部出现 1 次
    await act(async () => {
      await i18n.changeLanguage('zh-CN')
    })
    await renderCard({
      data: dualAndSingleFixture({
        timezone: 'America/Los_Angeles',
        items: [{
          identity_id: '99',
          display_name: 'claude-la',
          provider: 'claude',
          subscription: { provider: 'claude', plan: 'pro' },
          pools: [{
            group_key: '',
            group_label: '',
            usage_ready: true,
            cost_stale: false,
            cost_incomplete: false,
            settled_points: 50,
            settled_tokens: 20_000_000,
            settled_cost_usd: 4.5,
            tokens_per_point: 400_000,
            cost_per_point_usd: 0.09,
            avg_used_percent: 26,
            current_used_percent: 15,
            cycles: [{
              id: 501,
              status: 'completed',
              effective_started_at: '2026-12-01T02:00:00Z',
              effective_ended_at: '2026-12-08T02:00:00Z',
              reset_at: '2026-12-08T02:00:00Z',
              used_percent: 26,
              settled_points: 26,
              tokens_per_point: 400_000,
              cost_per_point_usd: 0.09,
              usage_ready: true,
              cost_stale: false,
              cost_incomplete: false,
            }],
          }],
        }],
      }),
      loading: false,
    })

    const zhHeaders = Array.from(container.querySelectorAll('thead th')).map((th) => th.textContent?.trim())
    expect(zhHeaders).toEqual([
      '订阅账号',
      '订阅套餐',
      '每 1% 价值',
      '满额 / 周',
      '满额 / 月',
      '平均周用量',
      '月均实际价值',
      '实际回本',
    ])
    // $0.09 * 100 * (52/12) * 0.26 = $10.14，对比 $20/月诚实显示 ×0.5 未回本
    const claudeCells = container.querySelectorAll('tbody tr[data-identity-id="99"] th, tbody tr[data-identity-id="99"] td')
    expect(claudeCells[6].textContent).toBe('$10.14')
    expect(claudeCells[7].textContent).toBe('×0.5')

    const usageTrigger = container.querySelector<HTMLElement>('[data-weekly-usage-trigger="true"]')!
    await act(async () => {
      usageTrigger.focus()
    })
    const usageTooltip = activeTooltip(usageTrigger)
    expect(usageTooltip).not.toBeNull()
    expect(usageTooltip!.querySelectorAll('[data-tooltip-pool-section]')).toHaveLength(0)
    expect(usageTooltip!.textContent).toContain('周均已用：26%')
    expect((usageTooltip!.textContent?.match(/已用/g) ?? [])).toHaveLength(1)
    expect(usageTooltip!.textContent).toContain('11/30 – 12/07')
  })

  it('hides all monetary and return columns across the whole row when any pool is cost_stale and handles first-week unsettled pools', async () => {
    await renderCard({
      data: {
        generated_at: '2026-12-01T04:00:00Z',
        timezone: 'UTC',
        items: [
          {
            identity_id: '30',
            display_name: 'ag-partial-stale',
            provider: 'antigravity',
            subscription: { provider: 'antigravity', plan: 'ultra' },
            pools: [
              {
                group_key: 'antigravity-gemini-models',
                group_label: 'Gemini',
                usage_ready: true,
                cost_stale: false,
                cost_incomplete: false,
                settled_points: 40,
                settled_tokens: 20_000_000,
                settled_cost_usd: 518,
                tokens_per_point: 500_000,
                cost_per_point_usd: 12.95,
                avg_used_percent: 60,
                current_used_percent: 10,
                cycles: [],
              },
              {
                group_key: 'antigravity-claude-and-gpt-models',
                group_label: 'Claude & GPT',
                usage_ready: true,
                cost_stale: true,
                cost_incomplete: false,
                settled_points: 20,
                settled_tokens: 1_000_000,
                settled_cost_usd: 0,
                tokens_per_point: 50_000,
                cost_per_point_usd: null,
                avg_used_percent: 80,
                current_used_percent: null,
                cycles: [],
              },
            ],
          },
          {
            identity_id: '31',
            display_name: 'first-week-settled',
            provider: 'claude',
            subscription: { provider: 'claude', plan: 'team' },
            pools: [{
              group_key: '',
              group_label: '',
              usage_ready: true,
              cost_stale: false,
              cost_incomplete: false,
              settled_points: 12,
              settled_tokens: 6_000_000,
              settled_cost_usd: 12,
              tokens_per_point: 500_000,
              cost_per_point_usd: 1,
              avg_used_percent: null,
              current_used_percent: 12,
              cycles: [{
                id: 600,
                status: 'current',
                effective_started_at: '2026-11-28T00:00:00Z',
                effective_ended_at: '2026-12-05T00:00:00Z',
                reset_at: '2026-12-05T00:00:00Z',
                used_percent: 12,
                settled_points: 12,
                tokens_per_point: 500_000,
                cost_per_point_usd: 1,
                usage_ready: true,
                cost_stale: false,
                cost_incomplete: false,
              }],
            }],
          },
          {
            identity_id: '32',
            display_name: 'fresh-account',
            provider: 'codex',
            subscription: { provider: 'codex', plan: 'plus' },
            pools: [{
              group_key: '',
              group_label: '',
              usage_ready: false,
              cost_stale: false,
              cost_incomplete: false,
              settled_points: 0,
              settled_tokens: 0,
              settled_cost_usd: 0,
              tokens_per_point: null,
              cost_per_point_usd: null,
              avg_used_percent: null,
              current_used_percent: 12,
              cycles: [{
                id: 601,
                status: 'current',
                effective_started_at: '2026-11-28T00:00:00Z',
                effective_ended_at: '2026-12-05T00:00:00Z',
                reset_at: '2026-12-05T00:00:00Z',
                used_percent: 12,
                settled_points: 0,
                tokens_per_point: null,
                cost_per_point_usd: null,
                usage_ready: false,
                cost_stale: false,
                cost_incomplete: false,
              }],
            }],
          },
        ],
      },
      loading: false,
    })

    // 任一池 cost_stale：整行 5 个金额/回本估值列（索引 2, 3, 4, 6, 7）全部显示「Price unavailable」，平均周用量保留 70%
    const partialStaleRow = container.querySelector<HTMLTableRowElement>('tbody tr[data-identity-id="30"]')!
    const partialCells = partialStaleRow.querySelectorAll('th, td')
    for (const idx of [2, 3, 4, 6, 7]) {
      expect(partialCells[idx].textContent).toBe('Price unavailable')
    }
    expect(partialStaleRow.textContent).not.toContain('$12.95')
    expect(partialStaleRow.textContent).not.toContain('$1,295')
    expect(partialCells[5].textContent).toBe('70%')

    const partialTrigger = partialStaleRow.querySelector<HTMLElement>('[data-per-point-trigger="true"]')!
    await act(async () => {
      partialTrigger.focus()
    })
    const partialTooltip = activeTooltip(partialTrigger)
    expect(partialTooltip?.textContent).toContain('Gemini · $12.95/1%')
    expect(partialTooltip?.textContent).toContain('Claude & GPT · Price unavailable')

    // 首周进行中但已有跨点下降的账号：前 3 个天花板列立即可见，后 3 个依赖完整周的列显示 —
    const firstWeekCells = container.querySelectorAll('tbody tr[data-identity-id="31"] th, tbody tr[data-identity-id="31"] td')
    expect(firstWeekCells[2].textContent).toBe('$1.00')
    expect(firstWeekCells[3].textContent).toBe('$100')
    expect(firstWeekCells[4].textContent).toBe('$433')
    expect(firstWeekCells[5].textContent).toBe('—')
    expect(firstWeekCells[6].textContent).toBe('—')
    expect(firstWeekCells[7].textContent).toBe('—')

    const freshTrigger = container.querySelector<HTMLElement>('tbody tr[data-identity-id="32"] [data-per-point-trigger="true"]')!
    await act(async () => {
      freshTrigger.focus()
    })
    expect(activeTooltip(freshTrigger)?.textContent).toContain('Calculating initial cycle usage')
  })

  it('keeps the new plan price while clearing prior estimates and tooltip details after a switch', async () => {
    const original = dualAndSingleFixture()
    await renderCard({ data: original, loading: false })
    const findTrigger = () => container.querySelector<HTMLElement>('tr[data-identity-id="25"] [data-per-point-trigger]')!
    await act(async () => findTrigger().focus())
    expect(activeTooltip(findTrigger())?.textContent).toContain('$13.20')

    const changed = { ...original.items[1], subscription: { provider: 'codex', plan: 'pro-10x' }, pools: [] }
    const data = dualAndSingleFixture({ items: [changed] })
    await renderCard({ data, loading: false })
    const cells = Array.from(container.querySelectorAll('tbody tr[data-identity-id="25"] > *'), (cell) => cell.textContent)
    expect(cells).toEqual(['codex-pro-main', 'Pro 10x$100/mo', 'No samples', '—', '—', '—', '—', '—'])
    expect(Array.from(container.querySelectorAll('[data-summary-metric]'), (metric) => metric.textContent))
      .toEqual(['$100', '—', '—', '—'])
    expect(container.querySelector('[data-weekly-usage-trigger]')).toBeNull()
    expect(document.querySelector('[data-subscription-quota-tooltip]')).toBeNull()
    const trigger = findTrigger()
    expect(trigger.getAttribute('aria-describedby')).toBeNull()
    expect(trigger.getAttribute('aria-label')).toContain('No samples')
    const help = container.querySelector<HTMLButtonElement>('[data-question-mark-help]')!
    expect(document.getElementById(help.getAttribute('aria-controls')!)?.textContent).toContain('current plan')

    await act(async () => {
      trigger.blur()
      trigger.focus()
    })
    expect(activeTooltip(trigger)?.textContent).toContain('No eligible weekly cycles')
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(activeTooltip(trigger)).toBeNull()
    expect(trigger.textContent).toBe('暂无样本')
    await act(async () => {
      trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      trigger.click()
    })
    expect(activeTooltip(trigger)?.textContent).toContain('暂不参与综合实际回本计算')
    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    expect(activeTooltip(trigger)).toBeNull()
    await act(async () => { await i18n.changeLanguage('zh-TW') })
    expect(trigger.textContent).toBe('暫無樣本')
  })

  it('supports touch tap toggle on incomplete-cost asterisk targets', async () => {
    await renderCard({ data: dualAndSingleFixture(), loading: false })

    const incompleteReturnTarget = container.querySelector<HTMLElement>('tbody tr[data-identity-id="18"] [data-return-multiple="true"]')!
    await act(async () => {
      incompleteReturnTarget.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch' }))
      incompleteReturnTarget.click()
    })
    expect(activeTooltip(incompleteReturnTarget)?.textContent).toContain('Some models lack pricing')

    await act(async () => {
      incompleteReturnTarget.click()
    })
    expect(activeTooltip(incompleteReturnTarget)).toBeNull()
  })

  it('renders loading, empty, and error states cleanly while preserving existing rows on refresh errors', async () => {
    await renderCard({ data: null, loading: true })
    expect(container.textContent).toContain('Loading...')

    await renderCard({ data: { generated_at: '2026-12-01T00:00:00Z', timezone: 'UTC', items: [] }, loading: false })
    expect(container.textContent).toContain('No Data')

    await renderCard({ data: null, loading: false, failed: true })
    expect(container.querySelector('[data-load-failure]')?.textContent).toContain('Unable to load subscription quotas.')
    expect(container.textContent).not.toContain('No Data')

    await renderCard({ data: dualAndSingleFixture(), loading: false, failed: true })
    expect(container.querySelector('[data-load-failure]')).toBeNull()
    expect(container.querySelector('tbody tr[data-identity-id="18"]')).not.toBeNull()
  })

  it('only renders inside AnalysisPanel when subscription quota props are supplied (omitted in KeyAnalysisPage)', async () => {
    await act(async () => root.render(
      <AnalysisPanel analysis={emptyAnalysis} loading={false} isDark={false} isMobile={false} />,
    ))
    expect(container.querySelector('[data-subscription-quota-card="true"]')).toBeNull()

    await act(async () => root.render(
      <AnalysisPanel
        analysis={emptyAnalysis}
        loading={false}
        subscriptionQuotas={dualAndSingleFixture()}
        subscriptionQuotasLoading={false}
        subscriptionQuotasError=""
        isDark={false}
        isMobile={false}
      />,
    ))
    const cards = Array.from(container.querySelectorAll('section'))
    expect(cards[cards.length - 1].getAttribute('data-subscription-quota-card')).toBe('true')
  })

  it('toggles data-scrolled on the table scroller only when horizontally scrolled beyond 1px and re-syncs on resize', async () => {
    await renderCard({ data: dualAndSingleFixture(), loading: false })

    const scroller = container.querySelector<HTMLDivElement>('[class*="tableScroller"]')!
    expect(scroller).not.toBeNull()
    expect(scroller.getAttribute('data-scrolled')).toBeNull()

    await act(async () => {
      scroller.scrollLeft = 1
      scroller.dispatchEvent(new Event('scroll'))
    })
    expect(scroller.getAttribute('data-scrolled')).toBeNull()

    await act(async () => {
      scroller.scrollLeft = 24
      scroller.dispatchEvent(new Event('scroll'))
    })
    expect(scroller.getAttribute('data-scrolled')).toBe('true')

    await act(async () => {
      scroller.scrollLeft = 0
      window.dispatchEvent(new Event('resize'))
    })
    expect(scroller.getAttribute('data-scrolled')).toBeNull()
  })

  it('preserves stacked compact plan cell, ring-free monetary values, warm weekValue color, sticky shadow, and mobile bounds', () => {
    const incompleteIdx = cardStyles.indexOf('.incompleteTarget {')
    const returnBadgeIdx = cardStyles.indexOf('.returnBadge {')
    expect(incompleteIdx).toBeGreaterThanOrEqual(0)
    expect(incompleteIdx).toBeLessThan(returnBadgeIdx)

    const planCellInnerRule = styleRuleBlock('\n.planCellInner {')
    expect(planCellInnerRule).toContain('flex-direction: column;')
    expect(planCellInnerRule).toContain('align-items: flex-start;')

    // 保留 100%/周 暖红琥珀强调色，且确认已移除全部数字外圈样式
    const weekValueRule = styleRuleBlock('\n.weekValue {')
    expect(weekValueRule).toContain('color: #b45309;')
    for (const removedSelector of ['.colTier', '.tierValue', '.tierValueActive']) {
      expect(cardStyles).not.toContain(removedSelector)
    }

    const perPointRule = styleRuleBlock('.perPointTrigger')
    expect(perPointRule).toContain('border-radius: 0;')
    expect(perPointRule).toMatch(/&:focus-visible\s*\{[\s\S]*?border-radius:\s*4px;/)

    const tableRule = styleRuleBlock('\n.table {')
    expect(tableRule).not.toContain('var(--quota-table-sticky-shadow)')
    expect(tableRule).not.toContain('thead th:nth-child(3)')
    const stickyCellRule = styleRuleBlock('\n.accountStickyCell {')
    expect(stickyCellRule).not.toContain('var(--quota-table-sticky-shadow)')
    const scrolledRule = styleRuleBlock("\n.tableScroller[data-scrolled='true'] {")
    expect(scrolledRule).toContain('.table thead th:first-child')
    expect(scrolledRule).toContain('.accountStickyCell')
    expect(scrolledRule).toContain('box-shadow: var(--quota-table-sticky-shadow);')

    for (const selector of ['\n.card {', '\n.tableSurface {', '\n.tableScroller {']) {
      const rule = styleRuleBlock(selector)
      expect(rule).toContain('width: 100%;')
      expect(rule).toContain('max-width: 100%;')
      expect(rule).toContain('min-width: 0;')
    }

    expect(styleRuleBlock('\n.colAccount {')).toMatch(/@include mobile\s*\{[\s\S]*?min-width:\s*144px;[\s\S]*?max-width:\s*168px;/)
    expect(stickyCellRule).toMatch(/@include mobile\s*\{[\s\S]*?min-width:\s*144px;[\s\S]*?max-width:\s*168px;/)
    expect(tableRule).toMatch(/@include mobile\s*\{[\s\S]*?padding:\s*9px 8px;/)
    expect(stickyCellRule).toContain('background: var(--quota-table-surface-bg);')
    expect(stickyCellRule).not.toContain('transparent')
    expect(tableRule).toContain('background: var(--quota-table-row-hover-bg);')

    // 浮层周期行 span 挂在 .richTooltip 下（优先级 0,2,0），压过 PortalTooltip .tooltip span（0,1,1）的默认断行规则。
    for (const [selector, expectedDisplay] of [
      ['\n.richTooltip .tooltipCycleRange {', 'display: inline;'],
      ['\n.richTooltip .tooltipCycleStatus {', 'display: inline-flex;'],
      ['\n.richTooltip .tooltipCyclePrimary {', 'display: inline;'],
      ['\n.richTooltip .tooltipCycleSecondary {', 'display: inline;'],
    ] as const) {
      const rule = styleRuleBlock(selector)
      expect(rule).toContain(expectedDisplay)
      expect(rule).toContain('white-space: nowrap;')
      expect(rule).toContain('overflow-wrap: normal;')
      expect(rule).not.toContain('!important')
    }
    const statusBaseIdx = cardStyles.indexOf('\n.richTooltip .tooltipCycleStatus {')
    const statusCurrentIdx = cardStyles.indexOf('\n.richTooltip .tooltipCycleStatusCurrent {')
    expect(statusBaseIdx).toBeGreaterThanOrEqual(0)
    expect(statusCurrentIdx).toBeGreaterThan(statusBaseIdx)
  })
})
