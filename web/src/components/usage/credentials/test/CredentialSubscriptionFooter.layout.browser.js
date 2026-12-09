// 组件级真实浏览器几何回归；通过 browser-test run 执行，完整页面另行验收。
// 卡片底栏同时出现 SIWC、订阅进度、续订按钮和三个操作按钮时，最窄的两列卡片（384px）仍应保持一行；
// 更窄时换成两行，状态组仍从左边开始。
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'vite'

const webRoot = fileURLToPath(new URL('../../../../../', import.meta.url))
const fixtureId = '\0credential-subscription-footer-layout'
const fixtureEntry = 'virtual:credential-subscription-footer-layout'
const DAY = 24 * 60 * 60 * 1000

const bundle = await build({
  root: webRoot,
  configFile: path.join(webRoot, 'vite.config.js'),
  configLoader: 'runner',
  cacheDir: path.join(tmpdir(), 'credential-subscription-footer-vite-cache'),
  logLevel: 'error',
  plugins: [{
    name: 'credential-subscription-footer-layout-fixture',
    resolveId: (id) => id === fixtureEntry ? fixtureId : null,
    load: (id) => id === fixtureId ? `
      import { createElement } from 'react'
      import { createRoot } from 'react-dom/client'
      import '@/styles/global.scss'
      import '@/components/ui'
      import i18n from '@/i18n'
      import { CredentialCardsView } from '@/components/usage/credentials/cards/CredentialCardsView'
      import { buildCredentialRows } from '@/components/usage/credentials/credentialViewModels'

      const DAY = ${DAY}
      const iso = (offset) => new Date(Date.now() + offset).toISOString()
      const { language, tone } = document.documentElement.dataset
      const periodEnd = tone === 'expired' ? iso(-12 * DAY) : iso(2 * DAY)
      const identity = {
        id: '1', name: 'team-alpha@corp.dev', auth_type: 1, auth_type_name: 'oauth', identity: 'auth-1',
        type: 'codex', provider: 'codex', prefix: '', disabled: false, priority: 0, is_deleted: false,
        siwc_bind_supported: true, siwc_bound: true, use_siwc: true, siwc_status: 'valid',
        total_requests: 12408, success_count: 12309, failure_count: 99, input_tokens: 0, output_tokens: 0,
        reasoning_tokens: 0, cache_read_tokens: 0, total_tokens: 0, last_aggregated_usage_event_id: '1',
        created_at: iso(-90 * DAY), updated_at: iso(-DAY),
        subscription_billing: {
          auto_renew: false, interval: 'month', interval_count: 1,
          current_period_start: iso(-28 * DAY), current_period_end: periodEnd,
          remind_at: iso(-5 * DAY), urgent_at: iso(-DAY), last_renewed_at: null, last_renewed_by: null,
        },
      }
      const quota = { id: 'auth-1', quota: [], rateLimitResetCreditsAvailableCount: 2 }
      const rows = buildCredentialRows([identity], new Map([['auth-1', quota]]))
      await i18n.changeLanguage(language)
      createRoot(document.getElementById('root')).render(createElement(CredentialCardsView, {
        rows, quotaUsageMode: 'current',
        onRefreshQuotaForAuthIndex: async () => {}, onResetQuotaForAuthIndex: async () => {},
        onEdit: () => {}, onRenewSubscription: async () => null,
      }))
    ` : null,
  }],
  build: {
    write: false,
    minify: false,
    cssMinify: false,
    rollupOptions: { input: fixtureEntry, output: { format: 'es', codeSplitting: false } },
  },
})
const script = bundle.output.find((item) => item.type === 'chunk')?.code
const css = bundle.output.filter((item) => item.type === 'asset' && item.fileName.endsWith('.css')).map((item) => item.source).join('\n')
assert.ok(script, 'fixture bundle must include the cards view')

const { launchBrowser } = await import(process.env.BROWSER_TEST_RUNTIME)
const scenarios = []
for (const language of ['zh', 'en']) {
  for (const tone of ['urgent', 'expired']) {
    scenarios.push({ language, tone, width: 384, singleLine: true })
    scenarios.push({ language, tone, width: 330, singleLine: false })
  }
}

for (const engine of ['chromium', 'webkit']) {
  const browser = await launchBrowser(engine)
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const pageErrors = []
    page.on('pageerror', (error) => pageErrors.push(error.message))
    for (const { language, tone, width, singleLine } of scenarios) {
      await page.route('http://subscription-footer.test/', (route) => route.fulfill({
        status: 200,
        contentType: 'text/html',
        body: `<!doctype html><html data-language="${language}" data-tone="${tone}"><head><style>${css}</style></head><body><div id="root" style="width:${width}px;margin:40px"></div></body></html>`,
      }))
      await page.goto('http://subscription-footer.test/')
      await page.addScriptTag({ content: script, type: 'module' })
      await page.locator('[data-subscription-renew]').waitFor()
      const layout = await page.evaluate(() => {
        const card = document.querySelector('[data-credential-card]')
        const renew = document.querySelector('[data-subscription-renew]')
        const footer = renew.closest('[data-subscription-tone]').parentElement.parentElement
        // 底栏子项垂直居中，比较中线而不是顶边；换行时中线会相差一整行。
        const centers = [...footer.children].map((child) => {
          const rect = child.getBoundingClientRect()
          return (rect.top + rect.bottom) / 2
        })
        const status = footer.firstElementChild.getBoundingClientRect()
        const footerLeft = footer.getBoundingClientRect().left + parseFloat(getComputedStyle(footer).paddingLeft)
        return {
          statusOffset: Math.round(status.left - footerLeft),
          toneAttr: document.querySelector('[data-subscription-tone]').getAttribute('data-subscription-tone'),
          sameLine: Math.max(...centers) - Math.min(...centers) <= 4,
          footerOverflow: footer.scrollWidth - footer.clientWidth,
          cardOverflow: card.scrollWidth - card.clientWidth,
          actionButtons: footer.lastElementChild.querySelectorAll('button').length,
        }
      })
      const label = `${engine} ${language} ${tone} width=${width}`
      assert.equal(layout.toneAttr, tone, `${label}: tone`)
      assert.equal(layout.actionButtons, 3, `${label}: edit, refresh and reset actions should render`)
      assert.ok(layout.footerOverflow <= 0 && layout.cardOverflow <= 0, `${label}: footer must not overflow (${layout.footerOverflow}/${layout.cardOverflow})`)
      if (singleLine) assert.ok(layout.sameLine, `${label}: status and actions should stay on one line`)
      else assert.ok(!layout.sameLine, `${label}: the narrow footer should wrap`)
      // 无论是否换行，状态组都从底栏左边开始，不随操作按钮挤到右边。
      assert.ok(Math.abs(layout.statusOffset) <= 1, `${label}: status should start at the left edge (${layout.statusOffset}px)`)
      await page.unroute('http://subscription-footer.test/')
      console.log(`PASS ${label}`)
    }
    assert.deepEqual(pageErrors, [], `${engine}: unexpected browser errors`)
  } finally {
    await browser.close()
  }
}
