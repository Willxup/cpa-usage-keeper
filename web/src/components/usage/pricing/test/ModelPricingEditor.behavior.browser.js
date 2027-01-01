// 真实组件及样式的离线浏览器回归：browser-test run <此文件>；完整页面另行验收。
import assert from 'node:assert/strict'
import { build } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const web = fileURLToPath(new URL('../../../../../', import.meta.url))
const { launchBrowser } = await import(process.env.BROWSER_TEST_RUNTIME)

// 编译当前真实编辑器与项目主题；about:blank 中执行，不启动应用或浏览器服务器。
const entry = path.join(web, 'pricing-browser-fixture.tsx')
const fixture = `
    import React from 'react'
    import { createRoot } from 'react-dom/client'
    import i18n from './src/i18n/index.ts'
    import './src/styles/global.scss'
    import './src/components/ui'
    import { ModelPricingEditor } from './src/components/usage/pricing/ModelPricingEditor'
    import { Select } from './src/components/ui/Select'
    const config = { model: 'claude-fixture', pricing_style: 'claude', cache_write_default_tier: 'short',
      base_prices: { input: 1, output: 2, cache_read: .5, cache_write: 3, cache_write_long: 6 },
      model_multiplier: 1, conditional_multipliers: [], branches: [{
        id: 'branch', name: 'Branch', context: { type: 'gt', threshold: 100 }, days: 'all',
        period: { type: 'window', start: '09:10', end: '17:20' },
        prices: { input: 1, output: 2, cache_read: .5, cache_write: 3, cache_write_long: 6 },
      }] }
    function ReferenceSelect() {
      const [value, setValue] = React.useState('one')
      return <><button type="button">Before</button><Select value={value} onChange={setValue} ariaLabel="Reference Select"
        options={[{ value: 'one', label: 'One' }, { value: 'two', label: 'Two' }]} /></>
    }
    const root = createRoot(document.getElementById('root'))
    let serial = 0
    window.savedConfigs = []
    window.mountFixture = async (mode, lang = 'en') => {
      await i18n.changeLanguage(lang)
      window.savedConfigs = []
      const fixtureKey = mode + '-' + lang + '-' + ++serial
      root.render(<div data-fixture-key={fixtureKey}>
        {mode === 'reference' ? <ReferenceSelect /> : <ModelPricingEditor key={fixtureKey} open initialConfig={mode === 'add' ? null : config}
          modelOptions={['model-a', 'model-b']} onClose={() => {}}
          onSave={async cfg => { window.savedConfigs.push(JSON.parse(JSON.stringify(cfg))) }} />}
      </div>)
      return fixtureKey
    }
`
const [bundle] = await build({
  root: web,
  plugins: [{
    name: 'pricing-browser-fixture',
    resolveId(id) { if (id === entry) return id },
    load(id) { if (id === entry) return fixture },
  }],
  build: {
    write: false,
    lib: { entry, formats: ['iife'], name: 'PricingFixture' },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
})
const script = bundle.output.find(file => file.type === 'chunk')?.code
const css = bundle.output.find(file => file.fileName.endsWith('.css'))?.source
assert.ok(script && css, 'fixture must include the editor and its styles')

async function createPage(browser, viewport = { width: 1400, height: 1000 }, options = {}) {
  const page = await browser.newPage({ viewport, ...options })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.route('**/*', route => route.abort())
  await page.setContent(`<!doctype html><html><head><style>${css}</style></head><body><div id="root"></div></body></html>`)
  await page.evaluate(() => {
    const values = new Map()
    const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, String(value)), removeItem: key => values.delete(key), clear: () => values.clear() }
    Object.defineProperty(window, 'localStorage', { value: storage })
    Object.defineProperty(window, 'sessionStorage', { value: storage })
  })
  await page.addScriptTag({ content: script })
  return { page, errors }
}

async function maxGridRowControlTopDiff(page, selector) {
  return page.locator(selector).evaluate((gridEl) => {
    const rows = []
    for (const field of gridEl.children) {
      const ctrl = field.querySelector('input, button[aria-haspopup="listbox"]')
      if (!ctrl) continue
      const fr = field.getBoundingClientRect()
      const cr = ctrl.getBoundingClientRect()
      let row = rows.find(item => Math.abs(item.top - fr.top) <= 4)
      if (!row) {
        row = { top: fr.top, tops: [] }
        rows.push(row)
      }
      row.tops.push(cr.top)
    }
    return Math.max(0, ...rows.map(row => Math.max(...row.tops) - Math.min(...row.tops)))
  })
}

async function choose(page, selector, label) {
  await page.locator(selector).click()
  await page.getByRole('option', { name: label, exact: true }).click()
}

// 实际 Tab 导航并比较浏览器计算样式，而非只检查 activeElement 或源码。
async function tabTo(page, target) {
  for (let i = 0; i < 100; i++) {
    if (await target.evaluate(element => element === document.activeElement && element.matches(':focus-visible'))) return
    await page.keyboard.press('Tab')
  }
  throw new Error('could not reach requested focus-visible target with Tab')
}

async function focusStyle(target) {
  return target.evaluate(element => {
    const css = getComputedStyle(element), rect = element.getBoundingClientRect()
    return { shadow: css.boxShadow, outline: css.outlineStyle, border: css.borderColor, width: rect.width, height: rect.height }
  })
}

// 用浏览器合成共享焦点环与弹窗背景，兼容 CSS color-mix 的计算颜色。
function ringContrast({ shadow, background }) {
  const color = shadow.replace(/-?[\d.]+px/g, '').trim()
  if (!CSS.supports('color', color)) throw new Error('Unexpected focus ring color: ' + shadow)
  const context = document.createElement('canvas').getContext('2d')
  const luminance = (fill) => {
    context.fillStyle = fill
    context.fillRect(0, 0, 1, 1)
    const rgb = context.getImageData(0, 0, 1, 1).data.slice(0, 3)
    return Array.from(rgb).reduce((sum, value, index) => {
      const v = value / 255
      return sum + (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][index]
    }, 0)
  }
  const [low, high] = [luminance(background), luminance(color)].sort((a, b) => a - b)
  return (high + 0.05) / (low + 0.05)
}

const focusOnly = process.argv.includes('--focus-only')
const branchOnly = process.argv.includes('--branch-only')
const layoutOnly = process.argv.includes('--layout-only')
for (const engine of ['chromium', 'webkit']) {
  const browser = await launchBrowser(engine)
  try {
    if (!focusOnly && !branchOnly && !layoutOnly) for (const [name, edit, expected] of [['clear', '', null], ['zero', '0', 0], ['untouched', null, undefined]]) {
      const { page, errors } = await createPage(browser)
      try {
        await page.evaluate(() => window.mountFixture('edit'))
        const longInput = page.locator('[data-pricing-field="base_prices.cache_write_long"]')
        await longInput.waitFor({ state: 'visible' })
        assert.equal(await longInput.inputValue(), '6')
        if (edit !== null) await longInput.fill(edit)
        await page.locator('label:has([data-pricing-field="cache_write_tiered"])').click()
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.waitForFunction(() => window.savedConfigs.length === 1)
        const saved = await page.evaluate(() => window.savedConfigs[0])
        assert.equal(saved.cache_write_default_tier, null)
        if (name === 'untouched') assert.equal(Object.hasOwn(saved.base_prices, 'cache_write_long'), false)
        else assert.equal(saved.base_prices.cache_write_long, expected)
        assert.deepEqual(errors, [])
        console.log(`PASS ${engine}: ${name} long -> tiered OFF save preserves field presence`)
      } finally { await page.close() }
    }
    if (!focusOnly && !branchOnly && !layoutOnly) for (const mode of ['add', 'edit']) for (const action of ['save-flat', 're-enable']) {
      const { page, errors } = await createPage(browser)
      try {
        await page.evaluate(mode => window.mountFixture(mode), mode)
        const tierSwitch = page.locator('label:has([data-pricing-field="cache_write_tiered"])')
        await tierSwitch.waitFor({ state: 'visible' })
        if (mode === 'add') {
          for (const key of ['input', 'output', 'cache_read', 'cache_write']) {
            await page.locator(`[data-pricing-field="base_prices.${key}"]`).fill('1')
          }
          await tierSwitch.click()
        }
        await page.locator('[data-pricing-field="base_prices.cache_write_long"]').fill('-1')
        await tierSwitch.click()
        assert.equal(await page.locator('[data-pricing-field="base_prices.cache_write_long"]').count(), 0)
        if (action === 'save-flat') {
          await page.getByRole('button', { name: 'Save', exact: true }).click()
          await page.waitForFunction(() => window.savedConfigs.length === 1)
          const saved = await page.evaluate(() => window.savedConfigs[0])
          assert.equal(saved.cache_write_default_tier, null)
          assert.equal(Object.hasOwn(saved.base_prices, 'cache_write_long'), false)
        } else {
          await tierSwitch.click()
          const longInput = page.locator('[data-pricing-field="base_prices.cache_write_long"]')
          assert.equal(await longInput.inputValue(), '-1')
          await page.getByRole('button', { name: 'Save', exact: true }).click()
          await page.waitForFunction(() => document.activeElement?.getAttribute('data-pricing-field') === 'base_prices.cache_write_long')
          assert.equal(await longInput.getAttribute('aria-invalid'), 'true')
          assert.equal(await page.evaluate(() => window.savedConfigs.length), 0)
          await longInput.fill('0')
          await page.getByRole('button', { name: 'Save', exact: true }).click()
          await page.waitForFunction(() => window.savedConfigs.length === 1)
          assert.equal(await page.evaluate(() => window.savedConfigs[0].base_prices.cache_write_long), 0)
        }
        assert.deepEqual(errors, [])
        console.log(`PASS ${engine}: ${mode} invalid long ${action}`)
      } finally { await page.close() }
    }
    if (!focusOnly && !layoutOnly) for (const [raw, expected] of [['-1', undefined], ['0', 0], ['', null], ['6.25', 6.25]]) {
      const { page, errors } = await createPage(browser)
      try {
        await page.evaluate(() => window.mountFixture('edit'))
        const longInput = page.locator('[data-pricing-field="base_prices.cache_write_long"]')
        await longInput.waitFor({ state: 'visible' })
        await longInput.fill(raw)
        await page.locator('label:has([data-pricing-field="cache_write_tiered"])').click()
        const details = page.locator('[data-pricing-branches]')
        if (!await details.evaluate(element => element.open)) await details.locator('summary').click()
        await page.getByRole('button', { name: 'Add Branch', exact: true }).click()
        await page.locator('[data-pricing-field="name"]').fill('Low context')
        await choose(page, '[data-pricing-field="context.type"]', 'Less than or equal to')
        await page.locator('[data-pricing-field="context.threshold"]').fill('10')
        await page.getByRole('button', { name: 'Save Prices', exact: true }).click()
        await page.locator('[data-pricing-branch-editor]').waitFor({ state: 'hidden' })
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.waitForFunction(() => window.savedConfigs.length === 1)
        const saved = await page.evaluate(() => window.savedConfigs[0])
        assert.equal(saved.cache_write_default_tier, null)
        assert.equal(saved.branches.length, 2)
        assert.equal(saved.branches[0].prices.cache_write_long, 6)
        const prices = saved.branches[1].prices
        if (expected === undefined) assert.equal(Object.hasOwn(prices, 'cache_write_long'), false)
        else assert.equal(prices.cache_write_long, expected)
        assert.deepEqual(errors, [])
        console.log(`PASS ${engine}: flat new branch from long=${JSON.stringify(raw)} saved with correct payload`)
      } finally { await page.close() }
    }
    if (!focusOnly && !layoutOnly) {
      const { page, errors } = await createPage(browser)
      try {
        await page.evaluate(() => window.mountFixture('edit'))
        await page.locator('[data-pricing-field="base_prices.cache_write_long"]').fill('-1')
        const tierSwitch = page.locator('label:has([data-pricing-field="cache_write_tiered"])')
        await tierSwitch.click()
        const details = page.locator('[data-pricing-branches]')
        if (!await details.evaluate(element => element.open)) await details.locator('summary').click()
        await page.getByRole('button', { name: 'Add Branch', exact: true }).click()
        await page.locator('[data-pricing-field="name"]').fill('Low context')
        await choose(page, '[data-pricing-field="context.type"]', 'Less than or equal to')
        await page.locator('[data-pricing-field="context.threshold"]').fill('10')
        await page.getByRole('button', { name: 'Save Prices', exact: true }).click()
        await page.locator('[data-pricing-branch-editor]').waitFor({ state: 'hidden' })
        await tierSwitch.click()
        const longInput = page.locator('[data-pricing-field="base_prices.cache_write_long"]')
        assert.equal(await longInput.inputValue(), '-1')
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.waitForFunction(() => document.activeElement?.getAttribute('data-pricing-field') === 'base_prices.cache_write_long')
        assert.equal(await longInput.getAttribute('aria-invalid'), 'true')
        await longInput.fill('6')
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        const branchLong = page.locator('[data-pricing-field="prices.cache_write_long"]')
        await branchLong.waitFor({ state: 'visible' })
        assert.equal(await branchLong.inputValue(), '-1')
        assert.equal(await branchLong.getAttribute('aria-invalid'), 'true')
        await branchLong.fill('7')
        await page.getByRole('button', { name: 'Save Prices', exact: true }).click()
        await page.locator('[data-pricing-branch-editor]').waitFor({ state: 'hidden' })
        await page.getByRole('button', { name: 'Save', exact: true }).click()
        await page.waitForFunction(() => window.savedConfigs.length === 1)
        const saved = await page.evaluate(() => window.savedConfigs[0])
        assert.equal(saved.base_prices.cache_write_long, 6)
        assert.equal(saved.branches[1].prices.cache_write_long, 7)
        assert.deepEqual(errors, [])
        console.log(`PASS ${engine}: re-enabling tiered switch retains and validates both drafts`)
      } finally { await page.close() }
    }
    if (!focusOnly && !branchOnly) {
      // 验证紧凑内联顶栏、999px 胶囊圆角与 36px 修长高度、标题层级、表面卡片内 3+3/4 列倍率对齐、空区块默认折叠及 1400/1000/390px × 英/简/繁零横向溢出。
      for (const viewport of [
        { width: 1400, height: 1000 },
        { width: 1000, height: 900 },
        { width: 390, height: 844 },
      ]) {
        const { page, errors } = await createPage(browser, viewport)
        try {
          await page.addStyleTag({ content: '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }' })
          for (const lang of ['en', 'zh', 'zh-TW']) {
            for (const mode of ['add', 'edit']) {
              const fixtureKey = await page.evaluate(([m, l]) => window.mountFixture(m, l), [mode, lang])
              await page.locator(`[data-fixture-key="${fixtureKey}"]`).waitFor({ state: 'attached' })
              await page.locator('[data-pricing-top-bar]').waitFor({ state: 'visible' })
              const initialState = await page.evaluate(() => {
                const branches = document.querySelector('[data-pricing-branches]')
                const conditions = document.querySelector('[data-pricing-conditions]')
                const dialog = document.querySelector('[role="dialog"]')
                const primaryButtons = dialog ? [...dialog.querySelectorAll('button.btn-primary')].length : 0
                const branchAddBtn = [...(branches?.querySelectorAll('button.btn') ?? [])].at(-1)
                const conditionAddBtn = [...(conditions?.querySelectorAll('button.btn') ?? [])].at(-1)
                return {
                  branchesOpen: Boolean(branches?.open),
                  conditionsOpen: Boolean(conditions?.open),
                  primaryButtons,
                  branchAddSecondary: Boolean(branchAddBtn?.classList.contains('btn-secondary')),
                  conditionAddSecondary: Boolean(conditionAddBtn?.classList.contains('btn-secondary')),
                }
              })
              assert.equal(initialState.branchesOpen, mode === 'edit', `${engine} ${viewport.width}px ${lang} ${mode}: branches default open mismatch`)
              assert.equal(initialState.conditionsOpen, false, `${engine} ${viewport.width}px ${lang} ${mode}: empty conditions should start collapsed`)
              assert.equal(initialState.primaryButtons, 1, `${engine} ${viewport.width}px ${lang} ${mode}: dialog should have only Save as primary button`)
              assert.equal(initialState.branchAddSecondary, true, `${engine} ${lang} ${mode}: Add Branch button should be secondary`)
              assert.equal(initialState.conditionAddSecondary, true, `${engine} ${lang} ${mode}: Add Condition button should be secondary`)

              if (mode === 'add') {
                // 先检查关闭分层（4 列）时 Model Multiplier 列宽精确对齐第 1 列。
                const flatAlignment = await page.evaluate(() => {
                  const first = document.querySelector('[data-pricing-field="base_prices.input"]')?.getBoundingClientRect()
                  const mult = document.querySelector('[data-pricing-field="model_multiplier"]')?.getBoundingClientRect()
                  const hint = document.querySelector('[data-pricing-field="model_multiplier"]')?.labels[0]?.parentElement?.nextElementSibling?.getBoundingClientRect()
                  return { first, mult, hint }
                })
                assert.ok(Math.abs(flatAlignment.mult.left - flatAlignment.first.left) <= 1, `${engine} ${viewport.width}px ${lang}: flat multiplier left mismatch`)
                assert.ok(Math.abs(flatAlignment.mult.width - flatAlignment.first.width) <= 1, `${engine} ${viewport.width}px ${lang}: flat multiplier width mismatch (${flatAlignment.mult.width} vs ${flatAlignment.first.width})`)
                if (viewport.width >= 1000) {
                  const multCenter = flatAlignment.mult.top + flatAlignment.mult.height / 2
                  const hintCenter = flatAlignment.hint.top + flatAlignment.hint.height / 2
                  assert.ok(Math.abs(hintCenter - multCenter) <= 2, `${engine} ${viewport.width}px ${lang}: flat multiplier hint vertical center mismatch`)
                }
                await page.locator('label:has([data-pricing-field="cache_write_tiered"])').click()
              }

              // 检查 OpenAI 30m/12h 与 Claude 5m/1h
              for (const [styleLabel, shortBadge, longBadge] of [['Claude', '5m', '1h'], ['OpenAI', '30m', '12h']]) {
                await choose(page, '[data-pricing-field="pricing_style"]', styleLabel)
                const metrics = await page.evaluate(() => {
                  const modal = document.querySelector('.modal-body')
                  const form = document.querySelector('form')
                  const firstInput = document.querySelector('[data-pricing-field="base_prices.input"]')
                  const shortInput = document.querySelector('[data-pricing-field="base_prices.cache_write"]')
                  const longInput = document.querySelector('[data-pricing-field="base_prices.cache_write_long"]')
                  const multInput = document.querySelector('[data-pricing-field="model_multiplier"]')
                  const styleTrigger = document.querySelector('[data-pricing-field="pricing_style"]')
                  const defaultTierTrigger = document.querySelector('[data-pricing-field="cache_write_default_tier"]')
                  const modelTrigger = document.querySelector('[data-pricing-field="model"]')
                  const tierSwitch = document.querySelector('[data-pricing-field="cache_write_tiered"]')
                  const switchTrack = tierSwitch?.nextElementSibling
                  const headingH3 = document.querySelector('form h3')
                  const firstLabel = firstInput?.labels[0]
                  const shortHeading = shortInput?.labels[0]?.firstElementChild
                  const longHeading = longInput?.labels[0]?.firstElementChild
                  const badgeEl = shortHeading?.children[1]
                  const shortGap = shortHeading ? (() => {
                    const a = shortHeading.children[0].getBoundingClientRect()
                    const b = shortHeading.children[1].getBoundingClientRect()
                    return Math.round(b.left - a.right)
                  })() : -1
                  const grid = shortInput?.labels[0]?.parentElement?.parentElement
                  const gridRects = grid ? [...grid.children].map(el => el.getBoundingClientRect()) : []
                  const topRowCount = gridRects.filter(r => Math.abs(r.top - gridRects[0].top) < 4).length
                  const branchCard = document.querySelector('[data-pricing-branch-id]')
                  const branchRateItems = branchCard ? [...branchCard.querySelectorAll('strong')].map(el => el.textContent) : []
                  const topBar = document.querySelector('[data-pricing-top-bar]')
                  const topBarRect = topBar?.getBoundingClientRect()
                  const topBarStyle = topBar ? getComputedStyle(topBar) : null
                  const topBarChildren = topBar ? [...topBar.children].map(el => el.getBoundingClientRect()) : []
                  const firstCenter = topBarChildren[0] ? topBarChildren[0].top + topBarChildren[0].height / 2 : 0
                  const topBarCentered = topBarChildren.length >= 2 && topBarChildren.every(r => Math.abs((r.top + r.height / 2) - firstCenter) <= 3)
                  const firstRect = firstInput?.getBoundingClientRect()
                  const multRect = multInput?.getBoundingClientRect()
                  const multHintRect = multInput?.labels[0]?.parentElement?.nextElementSibling?.getBoundingClientRect()
                  const defaultCard = document.querySelector('[data-pricing-default-card]')
                  return {
                    modalOverflow: modal ? modal.scrollWidth - modal.clientWidth : 0,
                    formOverflow: form ? form.scrollWidth - form.clientWidth : 0,
                    shortText: badgeEl?.textContent ?? '',
                    longText: longHeading?.children[1]?.textContent ?? '',
                    shortGap,
                    topRowCount,
                    gridCount: gridRects.length,
                    branchRateItems,
                    topBarHeight: topBarRect ? Math.round(topBarRect.height) : 0,
                    topBarBorderTop: topBarStyle?.borderTopWidth ?? '',
                    topBarCentered,
                    inputRadius: firstInput ? getComputedStyle(firstInput).borderRadius : '',
                    selectRadius: styleTrigger ? getComputedStyle(styleTrigger).borderRadius : '',
                    defaultTierRadius: defaultTierTrigger ? getComputedStyle(defaultTierTrigger).borderRadius : '',
                    modelSelectRadius: modelTrigger ? getComputedStyle(modelTrigger).borderRadius : '',
                    inputHeight: firstInput ? firstInput.getBoundingClientRect().height : 0,
                    multHeight: multInput ? multInput.getBoundingClientRect().height : 0,
                    selectHeight: styleTrigger ? styleTrigger.getBoundingClientRect().height : 0,
                    defaultTierHeight: defaultTierTrigger ? defaultTierTrigger.getBoundingClientRect().height : 0,
                    modelSelectHeight: modelTrigger ? modelTrigger.getBoundingClientRect().height : 0,
                    switchTrackHeight: switchTrack?.getBoundingClientRect().height ?? 0,
                    badgeRadius: badgeEl ? getComputedStyle(badgeEl).borderRadius : '',
                    switchRadius: switchTrack ? getComputedStyle(switchTrack).borderRadius : '',
                    fieldLabelSize: firstLabel ? getComputedStyle(firstLabel).fontSize : '',
                    fieldLabelWeight: firstLabel ? getComputedStyle(firstLabel).fontWeight : '',
                    headingSize: headingH3 ? getComputedStyle(headingH3).fontSize : '',
                    headingWeight: headingH3 ? getComputedStyle(headingH3).fontWeight : '',
                    hasDefaultCard: Boolean(defaultCard && defaultCard.contains(firstInput) && defaultCard.contains(multInput)),
                    firstRect,
                    multRect,
                    multHintRect,
                  }
                })
                const defaultRowTopDiff = await maxGridRowControlTopDiff(page, '[data-pricing-default-card] > div:first-child')
                assert.ok(metrics.modalOverflow <= 1, `${engine} ${viewport.width}px ${lang} ${mode} ${styleLabel}: modal overflow ${metrics.modalOverflow}`)
                assert.ok(metrics.formOverflow <= 1, `${engine} ${viewport.width}px ${lang} ${mode} ${styleLabel}: form overflow ${metrics.formOverflow}`)
                assert.ok(defaultRowTopDiff <= 1, `${engine} ${viewport.width}px ${lang} ${mode} ${styleLabel}: default tiered grid row control top diff=${defaultRowTopDiff.toFixed(2)}px, want <= 1px`)
                assert.equal(metrics.shortText, shortBadge, `${engine} ${lang} ${styleLabel} short badge`)
                assert.equal(metrics.longText, longBadge, `${engine} ${lang} ${styleLabel} long badge`)
                assert.ok(metrics.shortGap >= 5 && metrics.shortGap <= 7, `${engine} ${lang} ${styleLabel} badge gap=${metrics.shortGap}px, want ~6px`)
                assert.equal(metrics.gridCount, 6)
                assert.equal(metrics.inputRadius, '999px', `${engine} ${lang}: input radius should be 999px capsule`)
                assert.equal(metrics.selectRadius, '999px', `${engine} ${lang}: style select radius should be 999px capsule`)
                assert.equal(metrics.defaultTierRadius, '999px', `${engine} ${lang}: default tier select radius should be 999px capsule`)
                assert.ok(Math.abs(metrics.inputHeight - 36) <= 0.5, `${engine} ${lang}: input height=${metrics.inputHeight}px, want 36px`)
                assert.ok(Math.abs(metrics.multHeight - 36) <= 0.5, `${engine} ${lang}: multiplier height=${metrics.multHeight}px, want 36px`)
                assert.ok(Math.abs(metrics.selectHeight - 36) <= 0.5, `${engine} ${lang}: style select height=${metrics.selectHeight}px, want 36px`)
                assert.ok(Math.abs(metrics.defaultTierHeight - 36) <= 0.5, `${engine} ${lang}: default tier select height=${metrics.defaultTierHeight}px, want 36px`)
                assert.ok(Math.abs(metrics.switchTrackHeight - 24) <= 0.5, `${engine} ${lang}: switch track height=${metrics.switchTrackHeight}px, want 24px`)
                if (mode === 'add') {
                  assert.equal(metrics.modelSelectRadius, '999px', `${engine} ${lang}: model select radius should be 999px capsule`)
                  assert.ok(Math.abs(metrics.modelSelectHeight - 36) <= 0.5, `${engine} ${lang}: model select height=${metrics.modelSelectHeight}px, want 36px`)
                }
                assert.equal(metrics.badgeRadius, '999px', `${engine} ${lang}: duration badge should stay 999px capsule`)
                assert.equal(metrics.switchRadius, '999px', `${engine} ${lang}: switch should stay 999px capsule`)
                assert.equal(metrics.fieldLabelSize, '12px', `${engine} ${lang}: field label font size`)
                assert.equal(metrics.fieldLabelWeight, '600', `${engine} ${lang}: field label font weight`)
                assert.equal(metrics.headingSize, '13px', `${engine} ${lang}: section heading font size`)
                assert.equal(metrics.headingWeight, '700', `${engine} ${lang}: section heading font weight`)
                assert.equal(metrics.hasDefaultCard, true, `${engine} ${lang}: prices and multiplier must share defaultPricesCard`)
                assert.equal(metrics.topBarBorderTop, '0px', `${engine} ${lang} ${mode}: top bar should have no heavy outer box`)
                assert.ok(Math.abs(metrics.multRect.left - metrics.firstRect.left) <= 1, `${engine} ${viewport.width}px ${lang} ${mode}: tiered multiplier left mismatch`)
                assert.ok(Math.abs(metrics.multRect.width - metrics.firstRect.width) <= 1, `${engine} ${viewport.width}px ${lang} ${mode}: tiered multiplier width mismatch (${metrics.multRect.width} vs ${metrics.firstRect.width})`)
                if (viewport.width >= 1000) {
                  assert.equal(metrics.topRowCount, 3, `${engine} ${viewport.width}px ${lang} ${styleLabel}: expected 3+3 grid, got ${metrics.topRowCount} in first row`)
                  assert.equal(metrics.topBarCentered, true, `${engine} ${viewport.width}px ${lang} ${mode}: top bar controls vertically center-aligned on single row`)
                  assert.ok(metrics.topBarHeight <= (mode === 'edit' ? 44 : 56), `${engine} ${viewport.width}px ${lang} ${mode}: compact top bar height=${metrics.topBarHeight}px`)
                  const multCenter = metrics.multRect.top + metrics.multRect.height / 2
                  const hintCenter = metrics.multHintRect.top + metrics.multHintRect.height / 2
                  assert.ok(Math.abs(hintCenter - multCenter) <= 2, `${engine} ${viewport.width}px ${lang} ${mode}: tiered multiplier hint vertical center mismatch`)
                }
                if (mode === 'edit') {
                  assert.ok(metrics.branchRateItems.includes('$3 / $6'), `${engine} ${lang}: branch card should merge tiered cache write as $3 / $6, got ${JSON.stringify(metrics.branchRateItems)}`)
                }
              }
              if (mode === 'edit') {
                await page.locator('[data-branch-action="edit"]').click()
                await page.locator('[data-pricing-branch-editor]').waitFor({ state: 'visible' })
                const branchGridMetrics = await page.evaluate(() => {
                  const editor = document.querySelector('[data-pricing-branch-editor]')
                  const grid = editor?.querySelector('fieldset:last-of-type > div')
                  const modal = document.querySelector('.modal-body')
                  return {
                    count: grid ? grid.children.length : 0,
                    overflow: modal ? modal.scrollWidth - modal.clientWidth : 0,
                  }
                })
                const branchRowTopDiff = await maxGridRowControlTopDiff(page, '[data-pricing-branch-editor] fieldset:last-of-type > div')
                assert.equal(branchGridMetrics.count, 5, `${engine} ${viewport.width}px ${lang}: branch tiered grid should have 5 fields`)
                assert.ok(branchGridMetrics.overflow <= 1, `${engine} ${viewport.width}px ${lang}: branch modal overflow ${branchGridMetrics.overflow}`)
                assert.ok(branchRowTopDiff <= 1, `${engine} ${viewport.width}px ${lang}: branch tiered grid row control top diff=${branchRowTopDiff.toFixed(2)}px, want <= 1px`)
              }
            }
          }
          assert.deepEqual(errors, [])
          console.log(`PASS ${engine}: compact header, 999px pill & 36px slim controls, hierarchy, card alignment, collapsed empty sections, 0 overflow across en/zh/zh-TW at ${viewport.width}x${viewport.height}`)
        } finally { await page.close() }
      }
      // 触屏媒体查询下仍保留 >= 44px 最小触控高度与 999px 胶囊圆角。
      {
        const { page, errors } = await createPage(browser, { width: 390, height: 844 }, { hasTouch: true })
        try {
          await page.addStyleTag({ content: '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }' })
          for (const mode of ['add', 'edit']) {
            const fixtureKey = await page.evaluate(m => window.mountFixture(m, 'en'), mode)
            await page.locator(`[data-fixture-key="${fixtureKey}"]`).waitFor({ state: 'attached' })
            await page.locator('[data-pricing-top-bar]').waitFor({ state: 'visible' })
            if (mode === 'add') await page.locator('label:has([data-pricing-field="cache_write_tiered"])').tap()
            const touch = await page.evaluate(() => {
              const input = document.querySelector('[data-pricing-field="base_prices.input"]')
              const styleTrigger = document.querySelector('[data-pricing-field="pricing_style"]')
              const defaultTierTrigger = document.querySelector('[data-pricing-field="cache_write_default_tier"]')
              const modelTrigger = document.querySelector('[data-pricing-field="model"]')
              const switchInput = document.querySelector('[data-pricing-field="cache_write_tiered"]')
              return {
                coarse: matchMedia('(pointer: coarse)').matches,
                inputHeight: input ? input.getBoundingClientRect().height : 0,
                styleHeight: styleTrigger ? styleTrigger.getBoundingClientRect().height : 0,
                defaultTierHeight: defaultTierTrigger ? defaultTierTrigger.getBoundingClientRect().height : 0,
                modelHeight: modelTrigger ? modelTrigger.getBoundingClientRect().height : 0,
                switchChecked: switchInput.checked,
                inputRadius: input ? getComputedStyle(input).borderRadius : '',
                styleRadius: styleTrigger ? getComputedStyle(styleTrigger).borderRadius : '',
                defaultTierRadius: defaultTierTrigger ? getComputedStyle(defaultTierTrigger).borderRadius : '',
                modelRadius: modelTrigger ? getComputedStyle(modelTrigger).borderRadius : '',
              }
            })
            const touchDefaultRowDiff = await maxGridRowControlTopDiff(page, '[data-pricing-default-card] > div:first-child')
            assert.equal(touch.coarse, true, `${engine} ${mode}: expected pointer: coarse under hasTouch`)
            assert.ok(touchDefaultRowDiff <= 1, `${engine} ${mode}: touch default tiered grid row control top diff=${touchDefaultRowDiff.toFixed(2)}px, want <= 1px`)
            assert.ok(touch.inputHeight >= 44, `${engine} ${mode}: touch input height=${touch.inputHeight}px, want >= 44px`)
            assert.ok(touch.styleHeight >= 44, `${engine} ${mode}: touch style select height=${touch.styleHeight}px, want >= 44px`)
            assert.ok(touch.defaultTierHeight >= 44, `${engine} ${mode}: touch default tier select height=${touch.defaultTierHeight}px, want >= 44px`)
            assert.equal(touch.switchChecked, true, 'touch switch enables tiered pricing')
            assert.equal(touch.inputRadius, '999px', `${engine} ${mode}: touch input radius should be 999px`)
            assert.equal(touch.styleRadius, '999px', `${engine} ${mode}: touch style select radius should be 999px`)
            assert.equal(touch.defaultTierRadius, '999px', `${engine} ${mode}: touch default tier select radius should be 999px`)
            if (mode === 'add') {
              assert.ok(touch.modelHeight >= 44, `${engine} add: touch model select height=${touch.modelHeight}px, want >= 44px`)
              assert.equal(touch.modelRadius, '999px', `${engine} add: touch model select radius should be 999px`)
            } else {
              await page.locator('[data-branch-action="edit"]').tap()
              await page.locator('[data-pricing-branch-editor]').waitFor({ state: 'visible' })
              const branchTouchDiff = await maxGridRowControlTopDiff(page, '[data-pricing-branch-editor] fieldset:last-of-type > div')
              assert.ok(branchTouchDiff <= 1, `${engine} touch branch tiered grid row control top diff=${branchTouchDiff.toFixed(2)}px, want <= 1px`)
            }
          }
          assert.deepEqual(errors, [])
          console.log(`PASS ${engine}: coarse pointer: 44px minimum inputs and selects, tier switch responds to a label tap`)
        } finally { await page.close() }
      }
    }
    if (!branchOnly && !layoutOnly) for (const theme of ['default', 'dark']) {
      const { page, errors } = await createPage(browser)
      try {
        await page.addStyleTag({ content: '*, *::before, *::after { animation-duration: 0s !important; transition-duration: 0s !important; }' })
        if (theme !== 'default') await page.locator('html').evaluate((element, value) => element.setAttribute('data-theme', value), theme)
        await page.evaluate(() => window.mountFixture('reference'))
        const reference = page.getByRole('button', { name: 'Reference Select: One', exact: true })
        await reference.waitFor({ state: 'visible' })
        const referenceBefore = await focusStyle(reference)
        await tabTo(page, reference)
        const referenceFocused = await focusStyle(reference)
        assert.notEqual(referenceFocused.shadow, referenceBefore.shadow, `${engine}/${theme}: reference focus must be visible`)
        assert.notEqual(referenceFocused.shadow, 'none')
        const cases = [
          ['add', '[data-pricing-field="model"]'], ['add', '[data-pricing-field="pricing_style"]'],
          ['add', '[data-pricing-field="cache_write_tiered"]'],
          ['edit', '[data-pricing-field="pricing_style"]'], ['edit', '[data-pricing-field="cache_write_tiered"]'],
          ['edit', '[data-pricing-field="cache_write_default_tier"]'],
          ['branch', '[data-pricing-field="context.type"]'], ['branch', '[data-pricing-field="period.type"]'],
          ['branch', '[data-pricing-field="period.start"]'], ['branch', '[data-pricing-minute="period.start"]'],
          ['branch', '[data-pricing-field="period.end"]'], ['branch', '[data-pricing-minute="period.end"]'],
        ]
        for (const [mode, selector] of cases) {
          const fixtureKey = await page.evaluate(mode => window.mountFixture(mode === 'branch' ? 'edit' : mode), mode)
          await page.locator(`[data-fixture-key="${fixtureKey}"]`).waitFor({ state: 'attached' })
          await page.locator('[role="dialog"]').waitFor({ state: 'visible' })
          if (mode === 'branch') {
            const details = page.locator('[data-pricing-branches]')
            if (!await details.evaluate(element => element.open)) await details.locator('summary').click()
            await page.locator('[data-branch-action="edit"]').click()
          }
          const target = page.locator(selector)
          await target.waitFor({ state: 'visible' })
          await target.evaluate(element => element.blur())
          const isSwitch = selector.includes('cache_write_tiered')
          const visibleControl = isSwitch ? target.locator('+ span') : target
          const before = await focusStyle(visibleControl)
          await tabTo(page, target)
          const focused = await focusStyle(visibleControl)
          const label = `${engine}/${theme}/${mode}/${selector}`
          if (isSwitch) {
            assert.notEqual(focused.outline, before.outline, label)
            assert.equal(focused.outline, 'solid', label)
          } else {
            assert.notEqual(focused.shadow, before.shadow, `${label}: no visual focus change`)
            assert.equal(focused.shadow, referenceFocused.shadow, `${label}: focus shadow differs from common Select`)
            assert.equal(focused.outline, referenceFocused.outline, `${label}: focus outline differs from common Select`)
            assert.equal(focused.border, referenceFocused.border, `${label}: focus border differs from common Select`)
          }
          assert.ok(Math.abs(focused.width - before.width) < 1, `${label}: focus changed width ${before.width} -> ${focused.width}`)
          assert.ok(Math.abs(focused.height - before.height) < 1, `${label}: focus changed height ${before.height} -> ${focused.height}`)
          await page.keyboard.press('Tab')
          assert.deepEqual(await focusStyle(visibleControl), before, `${label}: focus style remained after Tab`)
        }
        // 同页普通输入使用相同主色 token 的边框/阴影，不把 Select 改成独立的焦点视觉。
        const input = page.locator('[data-pricing-field="name"]')
        const inputBefore = await focusStyle(input)
        await tabTo(page, input)
        const inputFocused = await focusStyle(input)
        assert.notEqual(inputFocused.border, inputBefore.border, `${engine}/${theme}: normal input focus did not change`)
        const modalBackground = await page.locator('.modal').evaluate(element => getComputedStyle(element).backgroundColor)
        const channels = modalBackground.match(/\d+/g)?.slice(0, 3).map(Number) ?? []
        const average = channels.reduce((sum, value) => sum + value, 0) / channels.length
        assert.ok(channels.length === 3 && (theme === 'dark' ? average < 128 : average > 128), `${engine}: ${theme} theme was not applied`)
        const contrast = await page.evaluate(ringContrast, { shadow: referenceFocused.shadow, background: modalBackground })
        assert.ok(contrast > 1, `${engine}/${theme}: focus ring should differ from the background`)
        assert.deepEqual(errors, [])
        const effectiveTheme = await page.locator('html').getAttribute('data-theme')
        console.log(`PASS ${engine}/${theme}: 10 selects match common Select and 2 switches show the shared track outline with real Tab; input focus border=${inputFocused.border}; background=${modalBackground}, theme=${effectiveTheme}; shared ring contrast≈${contrast.toFixed(2)}:1`)
      } finally { await page.close() }
    }
  } finally { await browser.close() }
}
