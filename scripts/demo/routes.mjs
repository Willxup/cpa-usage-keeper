import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const root = path.join(repoRoot, 'web/dist-demo')

function extractRoutePaths(source, marker) {
  const block = source.split(marker, 2)[1]?.split('};', 1)[0] ?? ''
  return [...block.matchAll(/:\s*'\/([-a-z]+)'/g)].map(match => match[1])
}

// 与 scripts/demo/check.py 共用同一份导航定义，防止后续新增页签漏生成静态入口。
const usageNav = await readFile(path.join(repoRoot, 'web/src/lib/usageNavigation.ts'), 'utf8')
const viewerNav = await readFile(path.join(repoRoot, 'web/src/features/key-viewer/navigation.ts'), 'utf8')
const routes = [...new Set([
  ...extractRoutePaths(usageNav, 'const USAGE_TAB_PATHS:'),
  ...extractRoutePaths(viewerNav, 'export const KEY_VIEWER_PAGE_PATHS:'),
])]
if (!routes.length) throw new Error('Could not enumerate application routes')

const html = await readFile(path.join(root, 'index.html'), 'utf8')
const marker = 'window.__APP_BASE_PATH__ = "__APP_BASE_PATH__";'
if (!html.includes(marker)) throw new Error('App base path placeholder is missing')
function entry(depth) {
  return html.replace('<head>', `<head>\n    <base href="${depth ? '../' : './'}">`).replace(marker, `
      const root = new URL('${depth ? '../' : './'}', window.location.href);
      document.querySelector('base').href = root.href;
      window.__APP_BASE_PATH__ = root.pathname.replace(/\\/$/, '');
      ${depth ? "window.history.replaceState(null, '', window.location.pathname.replace(/\\/$/, '') + window.location.search + window.location.hash);" : ''}`)
}
await writeFile(path.join(root, 'index.html'), entry(false))
for (const route of routes) {
  await mkdir(path.join(root, route), { recursive: true })
  await writeFile(path.join(root, route, 'index.html'), entry(true))
}
