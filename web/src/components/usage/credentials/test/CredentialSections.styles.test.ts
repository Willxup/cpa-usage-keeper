import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const credentialStyles = readFileSync(new URL('../CredentialSections.module.scss', import.meta.url), 'utf8')
const subscriptionBadgeStyles = readFileSync(new URL('../../shared/SubscriptionBadge/SubscriptionBadge.module.scss', import.meta.url), 'utf8')
const paginationStyles = readFileSync(new URL('../../../ui/PaginationBar.module.scss', import.meta.url), 'utf8')
const portalTooltipStyles = readFileSync(new URL('../../../ui/PortalTooltip.module.scss', import.meta.url), 'utf8')
const quotaStyles = readFileSync(new URL('../quota/CredentialQuota.module.scss', import.meta.url), 'utf8')
const healthStyles = readFileSync(new URL('../CredentialHealthPanel.module.scss', import.meta.url), 'utf8')
const inspectionStyles = readFileSync(new URL('../inspection/QuotaInspection.module.scss', import.meta.url), 'utf8')
const settingsStyles = readFileSync(new URL('../inspection/QuotaAutoRefreshSettings.module.scss', import.meta.url), 'utf8')

const cssBlock = (selector: string, source = credentialStyles) => {
  const start = source.indexOf(selector)
  expect(start).toBeGreaterThanOrEqual(0)
  const next = source.indexOf('\n.', start + selector.length)
  return source.slice(start, next === -1 ? undefined : next)
}

const scssRule = (source: string, selector: string, occurrence = 0) => {
  let start = -selector.length
  for (let index = 0; index <= occurrence; index += 1) {
    start = source.indexOf(selector, start + selector.length)
    expect(start).toBeGreaterThanOrEqual(0)
  }

  const openingBrace = source.indexOf('{', start + selector.length)
  expect(openingBrace).toBeGreaterThan(start)
  let depth = 1
  for (let index = openingBrace + 1; index < source.length; index += 1) {
    if (source[index] === '{') {
      depth += 1
    } else if (source[index] === '}' && --depth === 0) {
      return source.slice(start, index + 1)
    }
  }
  throw new Error(`Unclosed SCSS rule: ${selector}`)
}

describe('Credential section layout and accessibility', () => {
  it('wraps the section heading and actions on mobile', () => {
    expect(credentialStyles).toMatch(/\.credentialSectionHeader\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\) auto;/)
    expect(credentialStyles).toMatch(/@include mobile\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\);[\s\S]*?\.credentialSectionTitleRow\s*\{[\s\S]*?flex-wrap:\s*wrap;/)
    expect(cssBlock('.credentialSectionTitleBlock')).toContain('min-width: 0;')
  })

  it('bounds quota bars and reveals wrapped group tooltips on hover or keyboard focus', () => {
    expect(quotaStyles).toMatch(/\.credentialQuotaBars\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(150px, 1fr\)\);/)
    expect(quotaStyles).toMatch(/\.credentialQuotaBarBlock\s*\{[\s\S]*?min-width:\s*150px;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupBlock\s*\{[\s\S]*?grid-column:\s*1 \/ -1;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupBars\s*\{[\s\S]*?grid-template-columns:\s*repeat\(2, minmax\(150px, 1fr\)\);/)
    expect(quotaStyles).toMatch(/@include mobile\s*\{[\s\S]*?\.credentialQuotaGroupBars\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\);/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupTooltip\s*\{[\s\S]*?opacity:\s*0;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupTooltip\s*\{[\s\S]*?max-width:\s*min\(240px, 70vw\);/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupTooltip\s*\{[\s\S]*?overflow-wrap:\s*anywhere;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupTooltipTarget \.credentialQuotaGroupTooltip\s*\{[\s\S]*?white-space:\s*normal;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupTooltipTarget:hover \.credentialQuotaGroupTooltip[\s\S]*?opacity:\s*1;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaGroupTooltipTarget:focus-visible \.credentialQuotaGroupTooltip[\s\S]*?opacity:\s*1;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaBarTooltipRight \.credentialQuotaGroupTooltip\s*\{[\s\S]*?right:\s*0;[\s\S]*?left:\s*auto;/)
    expect(healthStyles).toMatch(/@include mobile\s*\{[\s\S]*?\.credentialHealthPanel\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\);/)
  })

  it('reveals health bucket tooltips on hover', () => {
    expect(healthStyles).toMatch(/\.credentialHealthCell\s*\{[\s\S]*?position:\s*relative;/)
    expect(healthStyles).toMatch(/\.credentialHealthTooltip\s*\{[\s\S]*?position:\s*absolute;/)
    expect(healthStyles).toMatch(/\.credentialHealthTooltip\s*\{[\s\S]*?opacity:\s*0;/)
    expect(healthStyles).toMatch(/\.credentialHealthCell:hover \.credentialHealthTooltip[\s\S]*?opacity:\s*1;/)
    expect(healthStyles).not.toMatch(/\.credentialHealthCell:focus-visible/)
  })

  it('keeps Credentials quota actions inside the mobile card boundary', () => {
    expect(quotaStyles).toMatch(/@include mobile\s*\{[\s\S]*?\.credentialQuotaBars\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0, 1fr\);/)
    expect(quotaStyles).toMatch(/@include mobile\s*\{[\s\S]*?\.credentialQuotaBarBlock\s*\{[\s\S]*?min-width:\s*0;/)
  })

  it('keeps expiry tooltips above scrolling content without intercepting pointers', () => {
    expect(portalTooltipStyles).toMatch(/\.tooltip\s*\{[\s\S]*?position:\s*fixed;/)
    expect(portalTooltipStyles).toMatch(/\.tooltip\s*\{[\s\S]*?pointer-events:\s*none;/)
    expect(credentialStyles).toMatch(/\.credentialExpiryTooltip\s*\{[\s\S]*?white-space:\s*nowrap;/)
    expect(cssBlock('.credentialExpiryTooltip')).not.toContain('overflow-wrap:')
  })

  it('bounds and scrolls the inspection results table', () => {
    expect(inspectionStyles).toMatch(/\.credentialInspectionResultsTable\s*\{[\s\S]*?max-height:\s*min\(52vh, 520px\);/)
    expect(inspectionStyles).toMatch(/\.credentialInspectionResultsTable\s*\{[\s\S]*?overflow-y:\s*auto;/)
  })

  it('keeps Credentials quota reset popovers visible outside the section card', () => {
    const popoverRule = scssRule(quotaStyles, '.credentialQuotaResetPopover')
    expect(quotaStyles).toMatch(/\.credentialQuotaResetAction\s*\{[\s\S]*?position:\s*relative;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetPopover\s*\{[\s\S]*?position:\s*fixed;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetPopover\s*\{[\s\S]*?max-height:\s*calc\(100vh - 24px\);/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetPopover\s*\{[\s\S]*?overflow-y:\s*auto;/)
    expect(popoverRule).toContain('z-index: var(--keeper-z-modal-popover);')
    expect(popoverRule).toContain('border-radius: var(--keeper-subcard-radius);')
    expect(popoverRule).toContain('background: var(--floating-surface, var(--bg-primary));')
    expect(popoverRule).toContain('box-shadow: var(--floating-shadow);')
    expect(popoverRule).toMatch(/prefers-reduced-motion:\s*reduce[\s\S]*?animation:\s*none !important;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetExpiryList\s*\{[\s\S]*?max-height:\s*min\(40vh, 220px\);/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetExpiryList\s*\{[\s\S]*?overflow-y:\s*auto;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetActions\s*\{[\s\S]*?flex-shrink:\s*0;/)
    expect(quotaStyles).not.toContain('.credentialQuotaResetCancelButton')
    expect(quotaStyles).not.toContain('.credentialQuotaResetConfirmButton')
    expect(quotaStyles).toMatch(/\.credentialQuotaResetTooltip\s*\{[\s\S]*?position:\s*absolute;/)
    expect(quotaStyles).toMatch(/\.credentialQuotaResetAction:hover \.credentialQuotaResetTooltip[\s\S]*?opacity:\s*1;/)
    expect(quotaStyles).not.toContain('.credentialQuotaResetAction:focus-within .credentialQuotaResetTooltip')
  })

  it('wraps quota errors and request metrics within their cells', () => {
    expect(scssRule(quotaStyles, '\n.credentialQuotaErrorMessage')).toContain('white-space: normal;')
    expect(credentialStyles).toMatch(/\.credentialMetricValueCell\s*\{[\s\S]*?white-space:\s*normal;/)
    expect(credentialStyles).toMatch(/\.credentialRequestMetric\s*\{[\s\S]*?align-items:\s*baseline;/)
    expect(credentialStyles).toMatch(/\.credentialRequestMetric\s*\{[\s\S]*?flex-wrap:\s*wrap;/)
    expect(credentialStyles).toMatch(/\.credentialRequestMetric\s*\{[\s\S]*?white-space:\s*normal;/)
    expect(credentialStyles).toMatch(/\.credentialRequestBreakdown\s*\{[\s\S]*?display:\s*inline-flex;/)
    expect(credentialStyles).toMatch(/\.credentialRequestBreakdown\s*\{[\s\S]*?white-space:\s*nowrap;/)
  })

  it('sizes sorting by its content via shared PaginationBar', () => {
    expect(scssRule(paginationStyles, '.sortControl')).toContain('display: inline-grid')
    expect(scssRule(paginationStyles, '.sortSizer', 1)).toContain('visibility: hidden')
    expect(scssRule(paginationStyles, '.sortSizer', 1)).toContain('white-space: nowrap')
    expect(scssRule(paginationStyles, '.sortSelect', 1)).toContain('width: 100%')
  })

  it('collapses disabled schedules and keeps their form inside the viewport', () => {
    expect(settingsStyles).toMatch(/\.credentialAutoRefreshSettingsModal\s*\{[\s\S]*?max-width:\s*min\(620px, calc\(100vw - 28px\)\);/)
    expect(cssBlock('.credentialAutoRefreshScheduleArea', settingsStyles)).toContain('grid-template-rows: 0fr;')
    expect(cssBlock('.credentialAutoRefreshScheduleAreaActive', settingsStyles)).toContain('grid-template-rows: 1fr;')
    expect(cssBlock('.credentialAutoRefreshIntervalField', settingsStyles)).toContain('max-width: 100%;')
  })

  it('disables badge motion for reduced-motion and slow-update devices', () => {
    expect(subscriptionBadgeStyles).toMatch(/prefers-reduced-motion:\s*reduce\),\s*\(update:\s*slow\)[\s\S]*?\.credentialPlanBadgeFlow[\s\S]*?\.credentialPlanBadgeCorona[\s\S]*?animation:\s*none/)
    expect(subscriptionBadgeStyles).toMatch(/prefers-reduced-motion:\s*reduce\),\s*\(update:\s*slow\)[\s\S]*?\.credentialPlanBadgeEnterprise::before[\s\S]*?animation:\s*none/)
    expect(subscriptionBadgeStyles).not.toMatch(/prefers-reduced-motion:[\s\S]*?\.credentialPlanBadgeFree::before/)
  })

  it('uses Select props instead of trigger-piercing rules for pagination and schedule selects', () => {
    expect(scssRule(paginationStyles, '.select')).not.toContain(':global(button)')
    expect(credentialStyles).not.toContain('.credentialPaginationSelect')
    expect(credentialStyles).not.toMatch(/:global\(\.(hint|error-box)\)/)
    expect(inspectionStyles).not.toContain('.credentialInspectionPageSizeSelect')
    expect(scssRule(settingsStyles, '.credentialAutoRefreshWeekdaySelect')).not.toContain('> button')
  })
})
