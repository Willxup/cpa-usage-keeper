import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const drawerStyles = readFileSync(new URL('../CredentialDetailDrawer.module.scss', import.meta.url), 'utf8')

describe('CredentialDetailDrawer styles', () => {
  it('keeps the drawer vertical scrollbar present via Modal body slot without global modal or button overrides', () => {
    const drawerBody = drawerStyles.match(/\.drawerBody\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(drawerBody).toMatch(/overflow-y:\s*scroll\s*;/)
    expect(drawerStyles).not.toMatch(/:global\(\.modal-/)
    expect(drawerStyles).not.toMatch(/:global\(\.btn\b/)
    expect(drawerStyles).not.toMatch(/:global\(\.loading-spinner/)
  })

  it('keeps four cumulative cards on desktop and two on mobile', () => {
    expect(drawerStyles).toMatch(/\.summaryGrid\s*\{[^}]*grid-template-columns:\s*repeat\(4,\s*minmax\(0,\s*1fr\)\)/)
    expect(drawerStyles).toMatch(/@include mobile\s*\{[\s\S]*?\.summaryGrid\s*\{\s*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(drawerStyles).not.toMatch(/grid-template-columns:\s*1fr\s*;/)
  })

  it('stacks native quota windows and native groups without changing the list layout', () => {
    expect(drawerStyles).toMatch(/\.quotaRows \[data-quota-key\]\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/)
    expect(drawerStyles).toMatch(/\.quotaRows \[data-quota-group\]\s*\{[^}]*> div\s*\{\s*grid-column:\s*1\s*\/\s*-1;/)
  })

  it('aligns flat quota group tooltips inward on desktop and mobile inside the drawer', () => {
    const [desktopStyles, mobileStyles = ''] = drawerStyles.split('@include mobile')
    expect(desktopStyles).toMatch(/> \[role='tooltip'\]\s*\{[^}]*right:\s*0;\s*left:\s*auto;[\s\S]*?&::after\s*\{\s*right:\s*14px;\s*left:\s*auto;\s*\}/)
    expect(mobileStyles).toMatch(/> \[role='tooltip'\]\s*\{[^}]*right:\s*auto;\s*left:\s*0;[\s\S]*?&::after\s*\{\s*right:\s*auto;\s*left:\s*14px;\s*\}/)
  })

  it('keeps the aliased account label borderless and wraps the primary title row on mobile', () => {
    const [desktopStyles, mobileStyles = ''] = drawerStyles.split('@include mobile')
    const accountBlock = desktopStyles.match(/\.drawerTitleAccount\s*\{([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(accountBlock).toContain('background:')
    expect(accountBlock).not.toMatch(/\bborder(?:-color)?\s*:/)
    expect(mobileStyles).toMatch(/\.drawerTitlePrimary\s*\{[^}]*flex-wrap:\s*wrap\s*;/)
  })
})
