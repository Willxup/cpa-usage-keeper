import { readFile, mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../web/dist-demo')
// 固定路由均由同一构建生成，不维护另一份页面或修改原应用路由。
const routes = ['overview', 'realtime', 'analysis', 'request-events', 'credentials', 'ai-provider', 'models', 'settings', 'key-overview', 'key-realtime', 'key-analysis']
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
