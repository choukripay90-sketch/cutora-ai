// Checks dist the way GitHub Pages serves it: under a sub-folder and without isolation headers.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { readFileSync } from 'node:fs'
import http from 'node:http'
import { extname } from 'node:path'
import { add, asFile, engineOf, iPhone, idle, launch, readPng, save } from './lib.mjs'

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.png': 'image/png', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.txt': 'text/plain', '.woff2': 'font/woff2' }
const ROOT = 'http://localhost:4198/cutora-ai/'
const server = http.createServer(async (q, r) => {
  const p = decodeURIComponent(new URL(q.url, ROOT).pathname)
  if (!p.startsWith('/cutora-ai/')) { r.writeHead(404); return r.end() }
  const f = p.slice(11) || 'index.html'
  try { const b = await readFile('dist/' + f); r.writeHead(200, { 'content-type': TYPES[extname(f)] ?? 'application/octet-stream', 'cache-control': 'max-age=600', vary: 'Accept-Encoding' }); r.end(b) } catch { r.writeHead(404); r.end() }
}).listen(4198)

const browser = await launch(), sample = asFile('sample.png', readFileSync('public/sample.png'))
for (const [name, options] of [['Computer', {}], ['iPhone 14 screen', { ...iPhone, defaultBrowserType: undefined }]]) {
  const context = await browser.newContext({ acceptDownloads: true, ...options }), page = await context.newPage(), errors = []
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push(m.text().slice(0, 200)))
  await page.goto(ROOT); assert.equal(await page.evaluate(() => crossOriginIsolated), false)
  await add(page, sample); await idle(page); const first = await engineOf(page)
  assert.equal(readPng((await save(page)).buffer).data[3], 0)
  await page.goto(ROOT); await page.reload(); await page.waitForTimeout(1500); await page.reload()
  const isolated = await page.evaluate(() => crossOriginIsolated)
  await context.setOffline(true); await add(page, sample); await idle(page)
  assert.match(await engineOf(page), /Netp/); assert.deepEqual(errors, [])
  console.log(`PASS  ${name}: first visit ${first}; later visits isolated: ${isolated}, offline ${await engineOf(page)}`)
  await context.close()
}
await browser.close(); server.close(); process.exit(0)
