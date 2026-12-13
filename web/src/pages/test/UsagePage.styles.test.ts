import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const readSource = (url: URL) => readFileSync(url, 'utf8').replace(/\r\n/g, '\n')

const usagePageStyles = readSource(new URL('../UsagePage.module.scss', import.meta.url))
const pageShellStyles = readSource(new URL('../../components/dashboard/PageShell.module.scss', import.meta.url))
const requestEventsStyles = readSource(new URL('../../components/usage/RequestEvents.module.scss', import.meta.url))
const overviewRealtimeStyles = readSource(new URL('../../components/usage/OverviewRealtime.module.scss', import.meta.url))
const overviewActivityStyles = readSource(new URL('../../components/usage/OverviewActivity.module.scss', import.meta.url))
const apiKeySettingsStyles = readSource(new URL('../../components/usage/ApiKeySettingsCard.module.scss', import.meta.url))
const sessionSettingsStyles = readSource(new URL('../../components/usage/SessionSettingsCard.module.scss', import.meta.url))
const credentialStyles = readSource(new URL('../../components/usage/credentials/CredentialSections.module.scss', import.meta.url))
const analysisPanelStyles = readSource(new URL('../../components/usage/analysis/AnalysisPanel.module.scss', import.meta.url))
const timeRangeControlStyles = readSource(new URL('../../components/usage/TimeRangeControl.module.scss', import.meta.url))
const pillSwitcherStyles = readSource(new URL('../../components/ui/PillSwitcher.module.scss', import.meta.url))

const styleRuleBlock = (source: string, selector: string) => {
  const start = source.indexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  const open = source.indexOf('{', start)
  expect(open).toBeGreaterThanOrEqual(0)
  const close = source.indexOf('\n}', open)
  expect(close).toBeGreaterThan(open)
  return source.slice(open + 1, close)
}

const cssHexVariable = (rule: string, name: string) => {
  const match = rule.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6});`))
  if (!match) throw new Error(`Missing CSS variable: ${name}`)
  return match[1]
}

const relativeLuminance = (hex: string) => {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
  const [red, green, blue] = channels.map((value) => (
    value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  ))
  return (0.2126 * red) + (0.7152 * green) + (0.0722 * blue)
}

describe('UsagePage responsive layout and accessibility', () => {
  it('lets dashboard page frames consume the mode-specific width cap', () => {
    expect(styleRuleBlock(pageShellStyles, '.pageFrame')).toContain('width: min(var(--keeper-page-max-width, 1245px), 100%);')
  })

  it('fills the available viewport consistently before the shared footer', () => {
    const shell = styleRuleBlock(pageShellStyles, '.pageShell')
    const frame = styleRuleBlock(pageShellStyles, '.pageFrame')
    const content = styleRuleBlock(pageShellStyles, '.contentColumn')
    const container = styleRuleBlock(pageShellStyles, '.container')

    expect(shell).toContain('min-height: 100svh;')
    expect(shell).toContain('display: flex;')
    expect(shell).toContain('flex-direction: column;')
    expect(frame).toContain('flex: 1 1 auto;')
    expect(content).toContain('flex: 1 1 auto;')
    expect(content).toContain('display: flex;')
    expect(content).toContain('flex-direction: column;')
    expect(container).toContain('flex: 1 1 auto;')
    expect(pageShellStyles).toMatch(/\.container\s*>\s*:last-child\s*\{[\s\S]*?flex:\s*1 0 auto;/)
  })

  it('lets short request and credential cards reach the common bottom gutter', () => {
    expect(requestEventsStyles).toMatch(/\.requestEventsCard:global\(\.card\)\s*\{[\s\S]*?flex:\s*1 0 auto;/)
    expect(usagePageStyles).toMatch(/\.credentialsSections,\s*\n\.settingsSections\s*\{[\s\S]*?flex:\s*1 0 auto;/)
    expect(usagePageStyles).toMatch(/\.credentialsSections\s*>\s*:last-child\s*\{[\s\S]*?flex:\s*1 0 auto;/)
    expect(credentialStyles).toMatch(/\.credentialSectionCard\s*\{[\s\S]*?display:\s*flex;[\s\S]*?flex-direction:\s*column;/)
    expect(credentialStyles).toMatch(/\.credentialEmptyState\s*\{[\s\S]*?flex:\s*1 1 auto;[\s\S]*?align-items:\s*center;[\s\S]*?justify-content:\s*center;/)
  })

  it('pins top notices to the viewport', () => {
    const notice = styleRuleBlock(usagePageStyles, '.updateCheckToast')
    expect(notice).toContain('position: fixed;')
    expect(notice).toContain('z-index: $z-notification;')
  })

  it('keeps the mobile API Key group and select at full available width', () => {
    const mobileToolbarStart = usagePageStyles.indexOf('@include mobile {\n  .tabPill')
    const mobileToolbarBlock = usagePageStyles.slice(mobileToolbarStart, usagePageStyles.indexOf('@media (prefers-reduced-motion: reduce)'))

    expect(mobileToolbarBlock).toMatch(/\.apiKeyFilterGroup\s*\{[\s\S]*?max-width:\s*100%;/)
    expect(mobileToolbarBlock).toMatch(/\.apiKeySelectControl\s*\{[\s\S]*?width:\s*100%;/)
  })

  it('keeps all five range modes fully visible with consistent content-aware spacing', () => {
    const modeSelector = styleRuleBlock(timeRangeControlStyles, '.modeSelector')
    const modeButton = styleRuleBlock(timeRangeControlStyles, '.modeButton,')

    expect(modeSelector).toContain('grid-template-columns: repeat(5, max-content);')
    expect(modeSelector).toContain('justify-content: space-between;')
    expect(modeButton).toContain('min-width: max-content;')
    expect(modeButton).toContain('width: auto;')
    expect(modeButton).toContain('white-space: nowrap;')
    expect(modeButton).not.toContain('text-overflow: ellipsis;')
    expect(modeButton).not.toContain('overflow: hidden;')
  })

  it('contains hour-list wheel scrolling at its own boundaries', () => {
    const hourList = styleRuleBlock(timeRangeControlStyles, '.customHourList')

    expect(hourList).toContain('position: relative;')
    expect(hourList).toContain('overscroll-behavior-y: contain;')
  })

  it('disables custom view motion when requested', () => {
    expect(timeRangeControlStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.customSummary,[\s\S]*?\.customPicker\s*\{[\s\S]*?animation:\s*none;/)
  })

  it('freezes the liquid and particles for reduced-motion users', () => {
    expect(timeRangeControlStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.sliderFill::before,[\s\S]*?\.sliderFill::after,[\s\S]*?\.liquidParticle\s*\{[\s\S]*?animation:\s*none;/)
  })

  it('keeps overview stats in a primary row and a four-card desktop grid', () => {
    expect(styleRuleBlock(overviewActivityStyles, '.primaryStatsRow')).toContain('display: flex;')
    expect(styleRuleBlock(overviewActivityStyles, '.secondaryStatsGrid')).toContain('grid-template-columns: repeat(4, minmax(0, 1fr));')
  })

  it('allows Daily Average and its primary row to grow with content', () => {
    const row = styleRuleBlock(overviewActivityStyles, '.primaryStatsRow')
    expect(row).toContain('min-height: 176px;')
    expect(row).not.toMatch(/(?:^|\n)\s*height:/)
    expect(styleRuleBlock(overviewActivityStyles, '.dailyAverageSlot')).toContain('display: flex;')
    expect(styleRuleBlock(overviewActivityStyles, '.primaryStatSlot')).toContain('display: flex;')
    expect(styleRuleBlock(overviewActivityStyles, '.statCard.dailyAverageCard {')).toContain('height: 100%;')
  })

  it('places the Daily Average reduced-motion override after its animation rules', () => {
    const slotStylesIndex = overviewActivityStyles.indexOf('.dailyAverageSlot {', overviewActivityStyles.indexOf('// Stats Layout'))
    const reducedMotionIndex = overviewActivityStyles.indexOf('@media (prefers-reduced-motion: reduce)', slotStylesIndex)
    const reducedMotionStyles = overviewActivityStyles.slice(reducedMotionIndex)

    expect(reducedMotionIndex).toBeGreaterThan(slotStylesIndex)
    expect(reducedMotionStyles).toMatch(/\.dailyAverageSlot\s*\{[\s\S]*?transition:\s*none;[\s\S]*?transform:\s*none;/)
  })

  it('keeps primary overview cards stacked in one column on mobile', () => {
    expect(overviewActivityStyles).toMatch(/\.primaryStatsRow\s*\{[\s\S]*?@include mobile\s*\{[\s\S]*?flex-direction:\s*column;[\s\S]*?overflow:\s*visible;/)
    expect(overviewActivityStyles).toMatch(/\.dailyAverageSlot\s*\{[\s\S]*?@include mobile\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?width:\s*100%;[\s\S]*?max-height:\s*0;[\s\S]*?margin-right:\s*0;[\s\S]*?margin-bottom:\s*-14px;/)
    expect(overviewActivityStyles).toMatch(/\.primaryStatsRowExpanded\s*\{[\s\S]*?@include mobile\s*\{[\s\S]*?\.dailyAverageSlot\s*\{[\s\S]*?max-height:\s*220px;[\s\S]*?margin-bottom:\s*0;/)
    expect(overviewActivityStyles).toMatch(/\.primaryStatSlot\s*\{[\s\S]*?@include mobile\s*\{[\s\S]*?flex:\s*0 0 auto;[\s\S]*?width:\s*100%;/)
  })

  it('reflows Activity and realtime grids for narrow screens', () => {
    expect(styleRuleBlock(overviewActivityStyles, '.recentActivityGrid')).toContain('grid-template-columns: repeat(auto-fit, minmax(min(100%, 530px), 1fr));')
    const realtimeGrid = styleRuleBlock(overviewRealtimeStyles, '.overviewRealtimeGrid')
    expect(realtimeGrid).toContain('grid-template-columns: repeat(2, minmax(0, 1fr));')
    expect(realtimeGrid).toMatch(/@include mobile\s*\{[^}]*grid-template-columns:\s*minmax\(0, 1fr\);/)
    expect(styleRuleBlock(overviewRealtimeStyles, '.overviewRealtimeCardFull')).toContain('grid-column: 1 / -1;')
  })

  it.each(['.tokenActivityCard', ":global([data-theme='dark']) .tokenActivityCard"])(
    'keeps heatmap levels distinguishable in %s', (selector) => {
      const rule = styleRuleBlock(overviewActivityStyles, selector)
      const luminance = [1, 2, 3, 4, 5].map((level) =>
        relativeLuminance(cssHexVariable(rule, `--token-activity-level-${level}`)))
      for (let index = 1; index < luminance.length; index += 1) {
        expect(luminance[index - 1]).toBeGreaterThan(luminance[index])
      }
    },
  )

  it('keeps inactive toolbar controls inert while Refresh stays outside the collapsing slot', () => {
    expect(styleRuleBlock(usagePageStyles, '.toolbarActionsRightAnimated')).toContain('grid-template-columns: minmax(0, 1fr) auto;')
    expect(styleRuleBlock(usagePageStyles, '.usageFilterTransition')).toContain('max-width: 0;')
    expect(styleRuleBlock(usagePageStyles, '.usageFilterTransitionInner')).toContain('overflow: hidden;')
    expect(styleRuleBlock(usagePageStyles, '.usageRefreshSlot')).toContain('flex: 0 0 auto;')
    expect(usagePageStyles).toMatch(/@include mobile\s*\{[\s\S]*?\.usageFilterTransitionOpen\s*\{[^}]*max-width:\s*100%;/)
  })

  it('collapses and expands the mobile filter height', () => {
    const reducedMotionStart = usagePageStyles.indexOf('@media (prefers-reduced-motion: reduce)')
    const mobileStart = usagePageStyles.lastIndexOf('@include mobile {', reducedMotionStart)
    const mobileStyles = usagePageStyles.slice(mobileStart, reducedMotionStart)
    expect(mobileStyles).toMatch(/\.toolbarActionsRightAnimated \.usageFilterTransition\s*\{[^}]*max-height:\s*0;/)
    expect(mobileStyles).toMatch(/\.toolbarActionsRightAnimated \.usageFilterTransitionOpen\s*\{[^}]*max-height:\s*280px;/)
  })

  it('keeps CPAMC range controls on the immediate toolbar layout path', () => {
    expect(usagePageStyles).toMatch(/\.usageFilterTransitionImmediate\s*\{[\s\S]*?display:\s*contents;/)
    expect(usagePageStyles).toMatch(/\.usageFilterTransitionImmediate\s+\.usageFilterTransitionInner\s*\{[\s\S]*?display:\s*contents;/)
  })

  it('keeps navigation scrollable when tab labels exceed the available width', () => {
    const tabs = styleRuleBlock(usagePageStyles, '.tabBarConnected')
    expect(tabs).toContain('max-width: 100%;')
    expect(tabs).toContain('overflow-x: auto;')
  })

  it('keeps connected tab labels on one line', () => {
    expect(styleRuleBlock(usagePageStyles, '.tabBarConnected .tabPill')).toContain('white-space: nowrap;')
  })

  it('keeps API Key cards scrollable and uses the card container for one, two, or three columns', () => {
    const body = styleRuleBlock(apiKeySettingsStyles, '.apiKeySettingsBody {')
    expect(body).toContain('container: api-key-settings / inline-size;')
    expect(body).toContain('max-height: var(--settings-list-scroll-height);')
    expect(body).toContain('overflow-y: auto;')
    expect(body).toContain('overflow-x: hidden;')
    expect(styleRuleBlock(apiKeySettingsStyles, '.apiKeySettingsList {')).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(apiKeySettingsStyles).toMatch(/@container api-key-settings \(min-width: 720px\)\s*\{[\s\S]*?grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/)
    expect(apiKeySettingsStyles).toMatch(/@container api-key-settings \(min-width: 1100px\)\s*\{[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/)
    expect(styleRuleBlock(apiKeySettingsStyles, '.apiKeySettingsItem {')).toContain('min-width: 0;')
    expect(styleRuleBlock(apiKeySettingsStyles, '.apiKeySettingsText {')).toContain('text-overflow: ellipsis;')
  })

  it('keeps session alias editing within the card and visibly focusable', () => {
    expect(styleRuleBlock(sessionSettingsStyles, '.sessionSettingsAliasEditorEditing')).toContain('width: min(236px, 100%);')
    expect(styleRuleBlock(sessionSettingsStyles, '.sessionSettingsAliasEditButton,')).toMatch(/&:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--primary-color\);/)
  })

  it('disables the current-session pulse for reduced motion', () => {
    expect(sessionSettingsStyles).toMatch(/@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.sessionSettingsCurrentDot\s*\{[^}]*animation:\s*none;/)
  })

  it('lets Session Management content shrink until it needs to scroll', () => {
    const sessionSettingsBodyBlock = sessionSettingsStyles.slice(
      sessionSettingsStyles.indexOf('.sessionSettingsBody {'),
      sessionSettingsStyles.indexOf('.sessionSettingsList')
    )
    const sessionSettingsMobileBlock = sessionSettingsStyles.slice(
      sessionSettingsStyles.indexOf('@include mobile {\n  .sessionSettingsCard:global(.card)')
    )
    const sessionSettingsMobileBodyBlock = sessionSettingsMobileBlock.slice(
      sessionSettingsMobileBlock.indexOf('  .sessionSettingsBody {'),
      sessionSettingsMobileBlock.indexOf('  .sessionSettingsItem {')
    )

    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsCard:global\(\.card\)\s*\{[\s\S]*?min-height:\s*auto;/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsBody\s*\{[\s\S]*?flex:\s*0 0 auto;/)
    expect(sessionSettingsBodyBlock).toMatch(/\n\s{2}max-height:\s*var\(--settings-list-scroll-height\);/)
    expect(sessionSettingsBodyBlock).not.toMatch(/\n\s{2}height:\s*var\(--settings-list-scroll-height\);/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsBody\s*\{[\s\S]*?overflow-y:\s*auto;/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsBody\s*\{[\s\S]*?overflow-x:\s*hidden;/)
    expect(sessionSettingsMobileBodyBlock).toMatch(/\n\s{4}max-height:\s*var\(--settings-list-scroll-height\);/)
    expect(sessionSettingsMobileBodyBlock).not.toMatch(/\n\s{4}height:\s*var\(--settings-list-scroll-height\);/)
  })

  it('uses the full Session Management row for a wrapping User-Agent and adaptive metadata', () => {
    const clientBlock = sessionSettingsStyles.slice(
      sessionSettingsStyles.indexOf('.sessionSettingsClient {'),
      sessionSettingsStyles.indexOf('.sessionSettingsClientLabel {'),
    )
    const sessionSettingsMobileBlock = sessionSettingsStyles.slice(
      sessionSettingsStyles.indexOf('@include mobile {\n  .sessionSettingsCard:global(.card)'),
    )

    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsItem\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) auto;/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsItem\s*\{[\s\S]*?grid-template-areas:\s*'summary actions'\s*'client client'\s*'details details';/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsDetails\s*\{[\s\S]*?grid-template-columns:\s*repeat\(auto-fit, minmax\(220px, 1fr\)\);/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsDetailItem\s*\{[\s\S]*?grid-template-columns:\s*max-content minmax\(0, 1fr\);[\s\S]*?align-items:\s*baseline;/)
    expect(clientBlock).toMatch(/white-space:\s*normal;/)
    expect(clientBlock).toMatch(/overflow-wrap:\s*anywhere;/)
    expect(clientBlock).not.toMatch(/text-overflow:\s*ellipsis;/)
    expect(clientBlock).not.toMatch(/white-space:\s*nowrap;/)
    expect(sessionSettingsMobileBlock).toMatch(/\.sessionSettingsItem\s*\{[\s\S]*?grid-template-areas:\s*'summary'\s*'client'\s*'details'\s*'actions';/)
  })

  it('contains wheel scrolling at overflowing card boundaries without trapping short lists', () => {
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\[data-scroll-boundary-contained='true'\],[\s\S]*?\.requestEventsLogSectionPanelInner\[data-scroll-boundary-contained='true'\]\s*\{[\s\S]*?overscroll-behavior-y:\s*contain;/)
    expect(apiKeySettingsStyles).toMatch(/\.apiKeySettingsBody\[data-scroll-boundary-contained='true'\]\s*\{[\s\S]*?overscroll-behavior-y:\s*contain;/)
    expect(sessionSettingsStyles).toMatch(/\.sessionSettingsBody\[data-scroll-boundary-contained='true'\]\s*\{[\s\S]*?overscroll-behavior-y:\s*contain;/)
  })



  it('keeps Analysis tooltips and heatmap labels accessible', () => {
    expect(styleRuleBlock(analysisPanelStyles, '.heatmapCell:focus-visible')).toMatch(/box-shadow:\s*0 0 0 2px/)
    const label = styleRuleBlock(analysisPanelStyles, '.heatmapModelLabel')
    expect(label).toContain('-webkit-line-clamp: 2;')
    expect(label).toContain('overflow-wrap: anywhere;')
    expect(styleRuleBlock(analysisPanelStyles, '.heatmapFloatingTooltip')).toContain('position: fixed;')
    expect(styleRuleBlock(analysisPanelStyles, '.modelEfficiencyFloatingTooltip')).toContain('pointer-events: none;')
  })

  it('keeps Request Event Log headers visible while the table scrolls', () => {
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\s*\{[\s\S]*?height:\s*clamp\(520px,\s*68vh,\s*760px\);/)
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\s*\{[\s\S]*?overflow:\s*auto;/)
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\s*\{[\s\S]*?thead\s+th\s*\{[\s\S]*?position:\s*sticky;/)
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\s*\{[\s\S]*?thead\s+th\s*\{[\s\S]*?top:\s*0;/)
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\s*\{[\s\S]*?thead\s+th\s*\{[\s\S]*?z-index:\s*2;/)
    expect(requestEventsStyles).toMatch(/\.requestEventsTableWrapper\s*\{[\s\S]*?\.table\s*\{[\s\S]*?border-collapse:\s*separate;/)
  })

  it('caps Request Event Log long text columns without forcing short aliases wide', () => {
    const apiKeyCellBlock = Array.from(
      requestEventsStyles.matchAll(/\.requestEventsAPIKeyCell\s*\{([^}]*)\}/g),
      (match) => match[1],
    ).at(-1)
    const sourceCellBlock = styleRuleBlock(requestEventsStyles, '.requestEventsSourceCell {')
    const deletedTagBlock = styleRuleBlock(requestEventsStyles, '.requestEventsDeletedTag')

    expect(apiKeyCellBlock).toMatch(/max-width:\s*240px;/)
    expect(sourceCellBlock).toMatch(/max-width:\s*280px;/)
    expect(sourceCellBlock).not.toContain('min-width:')
    expect(deletedTagBlock).toContain('white-space: nowrap;')
    expect(requestEventsStyles).toMatch(/\.modelCell\s*\{[\s\S]*?min-width:\s*110px;/)
    expect(requestEventsStyles).toMatch(/\.modelCell\s*\{[\s\S]*?max-width:\s*240px;/)
    expect(requestEventsStyles).toMatch(/\.requestEventsStackedCell\s*\{[\s\S]*?>\s*\.requestEventsModelIdentity\s*\{[\s\S]*?display:\s*flex;[\s\S]*?align-items:\s*center;/)
  })

  it('keeps shared Request Event metric styles non-wrapping', () => {
    const noWrapCellBlock = requestEventsStyles.slice(
      requestEventsStyles.indexOf('.requestEventsNoWrapCell {'),
      requestEventsStyles.indexOf('.requestEventsSourceCell')
    )

    expect(noWrapCellBlock).toMatch(/white-space:\s*nowrap;/)
    expect(noWrapCellBlock).toMatch(/font-variant-numeric:\s*tabular-nums;/)
    expect(requestEventsStyles).toMatch(/\.requestEventsExecutorCell\s*\{[\s\S]*?white-space:\s*nowrap;/)
  })

  it('disables Request Event column switch transitions for reduced motion', () => {
    expect(requestEventsStyles).toMatch(
      /@media \(prefers-reduced-motion: reduce\)\s*\{[\s\S]*?\.requestEventsColumnVisibilityTrack,[\s\S]*?\.requestEventsColumnVisibilityThumb\s*\{[\s\S]*?transition:\s*none;/
    )
  })

  it('keeps Realtime toolbar actions wrapping naturally and PillSwitcher toolbars contained on narrow screens', () => {
    expect(overviewRealtimeStyles).toMatch(
      /@include mobile\s*\{[\s\S]*?\.overviewRealtimeToolbar\s*>\s*\.overviewRealtimeActions\s*\{[\s\S]*?width:\s*auto;/
    )
    const toolbar = styleRuleBlock(pillSwitcherStyles, '.toolbar')
    const option = styleRuleBlock(pillSwitcherStyles, '.option')

    expect(toolbar).toContain('max-width: 100%;')
    expect(toolbar).toContain('overflow-x: auto;')
    expect(toolbar).toContain('scrollbar-width: none;')
    expect(option).toContain('flex-shrink: 0;')
    expect(pillSwitcherStyles).toMatch(/\.option[\s\S]*?&:focus-visible\s*\{[^}]*outline-offset:\s*(?:0|1px);/)
  })

  it('keeps UsagePage and RequestEvents selects free of trigger-piercing overrides', () => {
    expect(usagePageStyles).not.toContain('.usagePillControl')
    expect(styleRuleBlock(usagePageStyles, '.apiKeySelectControl {')).not.toContain(':global(button)')
    expect(requestEventsStyles).not.toMatch(/\.requestEventsSelect\s+(?:input|button)/)
    expect(requestEventsStyles).not.toMatch(/\.requestEventsResultSelect\s+button/)
  })

})
