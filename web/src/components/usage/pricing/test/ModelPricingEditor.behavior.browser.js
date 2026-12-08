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
    const config = { model: 'claude-fixture', pricing_style: 'claude', cache_write_default_tier: 'short',
      base_prices: { input: 1, output: 2, cache_read: .5, cache_write: 3, cache_write_long: 6 },
      model_multiplier: 1, conditional_multipliers: [], branches: [{
        id: 'branch', name: 'Branch', context: { type: 'gt', threshold: 100 }, days: 'all',
        period: { type: 'window', start: '09:10', end: '17:20' },
        prices: { input: 1, output: 2, cache_read: .5, cache_write: 3, cache_write_long: 6 },
      }] }
    const root = createRoot(document.getElementById('root'))
    let serial = 0
    window.savedConfigs = []
    window.mountFixture = async (mode, lang = 'en') => {
      await i18n.changeLanguage(lang)
      window.savedConfigs = []
      const fixtureKey = mode + '-' + lang + '-' + ++serial
      root.render(<div data-fixture-key={fixtureKey}>
        <ModelPricingEditor key={fixtureKey} open initialConfig={mode === 'add' ? null : config}
          modelOptions={['model-a', 'model-b']} onClose={() => {}}
          onSave={async cfg => { window.savedConfigs.push(JSON.parse(JSON.stringify(cfg))) }} />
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

async function choose(page, selector, label) {
  await page.locator(selector).click()
  await page.getByRole('option', { name: label, exact: true }).click()
}

const branchOnly = process.argv.includes('--branch-only')
for (const engine of ['chromium', 'webkit']) {
  const browser = await launchBrowser(engine)
  try {
    if (!branchOnly) for (const [name, edit, expected] of [['clear', '', null], ['zero', '0', 0], ['untouched', null, undefined]]) {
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
    if (!branchOnly) for (const mode of ['add', 'edit']) for (const action of ['save-flat', 're-enable']) {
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
    for (const [raw, expected] of [['-1', undefined], ['0', 0], ['', null], ['6.25', 6.25]]) {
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
    {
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
  } finally { await browser.close() }
}
