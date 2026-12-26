// Browser tests against the production build in dist/. Run: npm run build && npm run test:e2e [filter]
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { unzipSync } from 'fflate'
import { add, asFile, engineOf, iPhone, idle, image, keep, launch, open, readPng, save, serve, svg, URL_, useGpu, writePng } from './lib.mjs'

const only = process.argv[2], tests = [], results = []
const test = (name, run) => tests.push({ name, run })
const at = (p, x, y) => [...p.data.subarray((y * p.w + x) * 4, (y * p.w + x) * 4 + 4)]
const sha = (b) => createHash('sha256').update(b).digest('hex')
const sample = readFileSync('public/sample.png')
const notice = (page) => page.locator('.notice, main [role=alert]').first().innerText()
/** Compares fully opaque output pixels with the source at the same position. */
function changedPixels(src, out) { let bad = 0, n = 0; for (let i = 0; i < src.data.length; i += 4) if (out.data[i + 3] === 255) { n++; if (src.data[i] !== out.data[i] || src.data[i + 1] !== out.data[i + 1] || src.data[i + 2] !== out.data[i + 2]) bad++ } return { bad, n } }
const ART = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600"><rect width="800" height="600" fill="#fff"/><circle cx="400" cy="300" r="220" fill="#1d2a6b"/><circle cx="400" cy="300" r="150" fill="#fff"/><path d="M300 300h200M400 200v200" stroke="#111" stroke-width="3"/><path d="M60 60l120 40" stroke="#111" stroke-width="1.5"/></svg>`

test('Home loads, is isolated and has no errors', async (b) => {
  const { page, log } = await open(b)
  assert.equal(await page.locator('h1').innerText(), 'Perfect images. Zero backgrounds.')
  assert.equal(await page.evaluate(() => crossOriginIsolated), true)
  assert.equal(await page.evaluate(async () => (await Promise.all([...document.images].map((i) => i.decode().then(() => 1, () => 0)))).includes(0)), false, 'broken image')
  for (const r of ['remove', 'transparent', 'replace', 'enhance', 'upscale', 'print', 'batch', 'projects', 'settings', 'help', 'studio']) { await page.evaluate((x) => { location.hash = '#/' + x }, r); await page.locator('main h1').waitFor() ; await page.waitForTimeout(60) }
  for (const f of ['licenses.txt', 'manifest.webmanifest']) assert.equal(await page.evaluate(async (f) => { const r = await fetch(f); return r.ok && !(await r.text()).startsWith('<!') }, f), true, f)
  assert.deepEqual(log.errors, [])
})

test('Remove background and export a real transparent PNG with untouched pixels', async (b) => {
  const { page, log } = await open(b)
  await add(page, asFile('sample.png', sample)); await idle(page)
  const { buffer, name } = await save(page), src = readPng(sample), out = readPng(buffer)
  keep('cutout-fast.png', buffer)
  assert.equal(name, 'sample-cutout.png'); assert.deepEqual([out.w, out.h], [src.w, src.h])
  assert.equal(at(out, 5, 5)[3], 0); assert.equal(at(out, 600, 700)[3], 255)
  const { bad, n } = changedPixels(src, out); assert.equal(bad, 0, 'opaque pixels changed'); assert.ok(n > 100000)
  assert.deepEqual(log.errors, []); assert.deepEqual(log.external, [])
  return await engineOf(page)
})

test('Artwork mode keeps enclosed white, thin lines and exact colours', async (b) => {
  const { page } = await open(b), src = await svg(page, ART, 800, 600)
  await add(page, asFile('logo.png', writePng(src)), 'transparent'); await idle(page)
  let out = readPng((await save(page)).buffer)
  assert.equal(at(out, 5, 5)[3], 0); assert.deepEqual(at(out, 340, 250), [255, 255, 255, 255]); assert.equal(at(out, 400, 210)[3], 255)
  assert.ok(at(out, 120, 80)[3] > 100, 'thin line lost'); assert.equal(changedPixels(src, out).bad, 0)
  await page.getByRole('button', { name: /Also clear/ }).click(); await idle(page)
  out = readPng((await save(page)).buffer); assert.equal(at(out, 340, 250)[3], 0); assert.equal(at(out, 400, 210)[3], 255)
})

test('Line drawings stay in artwork mode even when almost everything is backdrop', async (b) => {
  const { page } = await open(b), src = image(1000, 1000, (x, y) => { const d = Math.abs(Math.hypot(x - 500, y - 500) - 300) < 2; return d ? [20, 20, 20, 255] : [255, 255, 255, 255] })
  await add(page, asFile('line.png', writePng(src)), 'transparent'); await idle(page); assert.match(await engineOf(page), /Artwork/)
  await page.getByRole('button', { name: /Also clear/ }).click(); await page.waitForTimeout(300); await idle(page); assert.match(await engineOf(page), /Artwork/)
  const out = readPng((await save(page)).buffer); assert.equal(at(out, 500, 500)[3], 0); assert.equal(at(out, 800, 500)[3], 255)
})

test('Brush, undo and redo change only the mask', async (b) => {
  const { page } = await open(b), src = await svg(page, ART, 800, 600)
  await add(page, asFile('logo.png', writePng(src)), 'transparent'); await idle(page)
  const first = (await save(page)).buffer
  await page.locator('.tools').getByRole('button', { name: 'Brush' }).click()
  const box = await page.locator('.stage canvas').first().boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2
  const stroke = async () => { await page.mouse.move(cx - 60, cy); await page.mouse.down(); await page.mouse.move(cx + 60, cy, { steps: 12 }); await page.mouse.up(); await page.waitForTimeout(200) }
  await stroke()
  const erased = readPng((await save(page)).buffer); assert.equal(at(erased, 400, 300)[3], 0); assert.equal(at(erased, 200, 300)[3], 255)
  await page.getByRole('button', { name: 'Undo' }).click(); assert.equal(sha((await save(page)).buffer), sha(first))
  await page.getByRole('button', { name: 'Redo' }).click(); assert.equal(at(readPng((await save(page)).buffer), 400, 300)[3], 0)
  await page.getByRole('radio', { name: 'Restore' }).or(page.locator('.props').getByRole('button', { name: 'Restore', exact: true })).first().click()
  await stroke()
  const back = readPng((await save(page)).buffer); assert.equal(at(back, 400, 300)[3], 255); assert.equal(changedPixels(src, back).bad, 0)
})

test('Crop, rotate, flip and resize give the right size and orientation', async (b) => {
  const { page } = await open(b), src = image(400, 200, (x, y) => [x < 200 ? 255 : 0, y < 100 ? 255 : 0, 60, 255])
  await add(page, asFile('quad.png', writePng(src)), 'enhance'); await idle(page)
  const tool = (n) => page.locator('.tools').getByRole('button', { name: n }).click()
  await tool('Crop'); await page.getByRole('button', { name: 'Rotate' }).click(); await page.waitForTimeout(200)
  let out = readPng((await save(page)).buffer); assert.deepEqual([out.w, out.h], [200, 400])
  assert.deepEqual(at(out, 190, 10), [255, 255, 60, 255]); assert.deepEqual(at(out, 10, 10), [255, 0, 60, 255])
  await page.getByRole('button', { name: 'Undo' }).click(); await tool('Crop')
  await page.getByRole('button', { name: 'Mirror' }).click(); await page.waitForTimeout(200)
  assert.deepEqual(at(readPng((await save(page)).buffer), 10, 10), [0, 255, 60, 255])
  await page.locator('.props').getByText('1:1', { exact: true }).click(); await page.getByRole('button', { name: 'Apply crop' }).click(); await page.waitForTimeout(200)
  out = readPng((await save(page)).buffer); assert.deepEqual([out.w, out.h], [200, 200])
  await tool('Resize'); await page.locator('.props').getByText('4×', { exact: true }).click()
  out = readPng((await save(page)).buffer); assert.deepEqual([out.w, out.h], [800, 800])
})

test('Print canvas exports 4500 x 5400 at 300 DPI, never stretched', async (b) => {
  const { page } = await open(b), src = await svg(page, ART, 800, 600)
  await add(page, asFile('logo.png', writePng(src)), 'print'); await idle(page)
  await page.locator('.canvas-list button', { hasText: '4500 × 5400' }).first().click(); await page.waitForTimeout(200)
  const t = Date.now(), { buffer } = await save(page, (d) => d.locator('.preset-row button', { hasText: 'Print ready' }).click()), out = readPng(buffer)
  assert.deepEqual([out.w, out.h, out.dpi], [4500, 5400, 300]); assert.equal(at(out, 10, 10)[3], 0)
  let x0 = 1e9, x1 = 0, y0 = 1e9, y1 = 0
  for (let y = 0; y < out.h; y += 4) for (let x = 0; x < out.w; x += 4) { const i = (y * out.w + x) * 4; if (out.data[i + 3] > 200 && out.data[i + 2] > 90 && out.data[i] < 60) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y) } }
  assert.ok(Math.abs((x1 - x0) / (y1 - y0) - 1) < 0.01, 'circle was stretched')
  return `24.3 MP PNG in ${((Date.now() - t) / 1000).toFixed(1)} s`
})

test('Solid background, JPG and WebP exports', async (b) => {
  const { page } = await open(b), src = await svg(page, ART, 800, 600)
  await add(page, asFile('logo.png', writePng(src)), 'transparent'); await idle(page)
  const corner = (buf, type) => page.evaluate(async ([s, type]) => { const i = await createImageBitmap(new Blob([Uint8Array.from(atob(s), (c) => c.charCodeAt(0))], { type })); const c = new OffscreenCanvas(i.width, i.height).getContext('2d'); c.drawImage(i, 0, 0); return [i.width, i.height, ...c.getImageData(5, 5, 1, 1).data] }, [buf.toString('base64'), type])
  const web = (await save(page, (d) => d.getByText('WebP', { exact: true }).click())).buffer
  assert.equal(web.toString('latin1', 8, 12), 'WEBP'); assert.equal((await corner(web, 'image/webp'))[5], 0)
  await page.locator('.tools').getByRole('button', { name: 'Background' }).click(); await page.locator('.scene-grid button', { hasText: 'Colour' }).click()
  const hex = page.locator('.props input:not([type=color]):not([type=range]):not([type=file])').first(); await hex.fill('#336699'); await hex.press('Enter'); await page.waitForTimeout(200)
  const jpg = (await save(page, (d) => d.getByText('JPG', { exact: true }).click())).buffer
  assert.equal(jpg.readUInt16BE(0), 0xffd8); const c = await corner(jpg, 'image/jpeg'); assert.deepEqual(c.slice(0, 2), [800, 600])
  for (const [i, v] of [51, 102, 153].entries()) assert.ok(Math.abs(c[2 + i] - v) < 5, 'colour ' + c)
})

test('Camera orientation is applied and metadata is removed', async (b) => {
  const { page } = await open(b)
  const jpg = Buffer.from(await page.evaluate(async () => { const c = document.createElement('canvas'); c.width = 300; c.height = 200; const g = c.getContext('2d'); g.fillStyle = '#c00'; g.fillRect(0, 0, 150, 200); g.fillStyle = '#00c'; g.fillRect(150, 0, 150, 200); return c.toDataURL('image/jpeg', 0.95).split(',')[1] }), 'base64')
  const tiff = Buffer.from('49492a0008000000020012010300010000000600000025880400010000002600000000000000' + '010001000200020000004e00000000000000', 'hex'), body = Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff])
  const head = Buffer.from([0xff, 0xe1, (body.length + 2) >> 8, (body.length + 2) & 255])
  const file = Buffer.concat([jpg.subarray(0, 2), head, body, jpg.subarray(2)])
  await add(page, asFile('phone.jpg', file, 'image/jpeg'), 'enhance'); await idle(page)
  const png = readPng((await save(page)).buffer); assert.deepEqual([png.w, png.h], [200, 300]); assert.ok(at(png, 100, 20)[0] > 180 && at(png, 100, 280)[2] > 180); assert.ok(!png.chunks.includes('eXIf'))
  const out = (await save(page, (d) => d.getByText('JPG', { exact: true }).click())).buffer; assert.equal(out.includes('Exif'), false)
})

test('Existing transparency is kept bit for bit', async (b) => {
  const { page } = await open(b), src = image(256, 256, (x, y) => [x, y, 128, Math.max(1, x)])
  await add(page, asFile('alpha.png', writePng(src))); await idle(page)
  assert.match(await notice(page), /already has transparency/)
  const out = readPng((await save(page)).buffer); assert.equal(Buffer.compare(Buffer.from(src.data), Buffer.from(out.data)), 0)
})

test('Broken, empty and unsupported files give clear errors', async (b) => {
  const { page } = await open(b), seen = []
  const big = Buffer.from(writePng(image(8, 8, () => [1, 2, 3, 255]))); big.writeUInt32BE(60000, 16); big.writeUInt32BE(60000, 20)
  for (const f of [asFile('broken.png', sample.subarray(0, 900)), asFile('empty.jpg', Buffer.alloc(0), 'image/jpeg'), asFile('notes.pdf', Buffer.from('%PDF-1.4 hello'), 'application/pdf'), asFile('huge.png', big)]) {
    await page.goto(URL_ + '#/remove'); await page.reload(); await add(page, f, 'remove'); await page.locator('[role=alert]').first().waitFor({ timeout: 20000 }); const t = await notice(page); assert.ok(t.length > 20 && !/undefined|\[object|TypeError/.test(t), t); seen.push(t.replace(/\s+/g, ' '))
  }
  return seen.join(' | ')
})

test('Cancel stops the work and the image can be processed again', async (b) => {
  const { page } = await open(b)
  await add(page, asFile('sample.png', sample)); await page.locator('.busy').getByRole('button', { name: 'Cancel' }).click({ timeout: 20000 })
  await page.waitForFunction(() => !document.querySelector('.busy')); assert.equal(await engineOf(page), undefined)
  await page.locator('.props').getByRole('button', { name: 'Remove background' }).click(); await page.waitForSelector('.busy'); await idle(page); assert.match(await engineOf(page), /Netp/)
})

test('Failed model download is reported and can be retried', async (b) => {
  const { page, context } = await open(b, { serviceWorkers: 'block' })
  await context.route('**/engine/**', (r) => r.abort())
  await add(page, asFile('sample.png', sample)); await page.locator('[role=alert]').waitFor({ timeout: 30000 }); assert.match(await notice(page), /could not be downloaded/)
  await context.unroute('**/engine/**')
  await page.locator('.props').getByRole('button', { name: 'Remove background' }).click(); await page.waitForSelector('.busy'); await idle(page); assert.match(await engineOf(page), /Netp/)
})

test('Batch: three good files, one broken, ZIP contains three', async (b) => {
  const { page } = await open(b), art = writePng(await svg(page, ART, 800, 600))
  await page.evaluate(() => { location.hash = '#/batch' })
  await page.getByTestId('batch-file').setInputFiles([asFile('one.png', sample), asFile('two.png', art), asFile('bad.png', Buffer.from('nope')), asFile('two.png', art)])
  await page.getByRole('button', { name: /^Process 4/ }).click(); await page.getByText('3 of 4 ready').waitFor({ timeout: 180000 }); await page.waitForTimeout(300)
  assert.equal(await page.locator('.jobs li.failed').count(), 1)
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download ZIP' }).click()])
  const files = unzipSync(readFileSync(await d.path())), names = Object.keys(files); assert.equal(names.length, 3)
  for (const n of names) { const p = readPng(Buffer.from(files[n])); assert.equal(at(p, 3, 3)[3], 0, n) }
  return names.join(', ')
})

test('Projects survive a reload, back up and restore', async (b) => {
  const { page } = await open(b), src = await svg(page, ART, 800, 600)
  await add(page, asFile('logo.png', writePng(src)), 'transparent'); await idle(page); const before = sha((await save(page)).buffer)
  await page.getByText('Saved on this device').waitFor({ timeout: 15000 })
  await page.goto(URL_ + '#/projects'); await page.reload(); await page.getByRole('button', { name: 'Open logo' }).click(); await idle(page); assert.equal(sha((await save(page)).buffer), before)
  await page.evaluate(() => { location.hash = '#/projects' })
  const [d] = await Promise.all([page.waitForEvent('download'), page.getByRole('button', { name: 'Download backup' }).click()]), backup = readFileSync(await d.path())
  await page.getByRole('button', { name: 'Delete', exact: true }).click(); await page.getByRole('button', { name: 'Delete project' }).click(); await page.getByText('No projects yet').waitFor()
  await page.locator('main input[type=file]').setInputFiles(asFile('logo.cutora', backup, 'application/octet-stream')); await page.getByRole('button', { name: /^Open logo/ }).click(); await idle(page); assert.equal(sha((await save(page)).buffer), before)
})

test('Works offline after first use', async (b) => {
  const { page, context } = await open(b)
  await page.evaluate(() => navigator.serviceWorker.ready); await page.reload(); await add(page, asFile('sample.png', sample)); await idle(page)
  await context.setOffline(true); await page.goto(URL_); await page.reload(); assert.equal(await page.locator('h1').innerText(), 'Perfect images. Zero backgrounds.')
  await add(page, asFile('sample.png', sample)); await idle(page); assert.match(await engineOf(page), /Netp/)
})

test('Security policy blocks sending data to other servers', async (b) => {
  const { page } = await open(b)
  assert.equal(await page.evaluate(() => fetch('https://example.com/', { mode: 'no-cors' }).then(() => 'sent', () => 'blocked')), 'blocked')
})

test('24 MP photo keeps full resolution', async (b) => {
  const { page } = await open(b), src = image(6000, 4000, (x, y) => { const d = Math.hypot(x - 3000, y - 2000) < 1300; return d ? [200, (x >> 4) & 255, 30, 255] : [70 + (y >> 6), 120, 160, 255] })
  await add(page, asFile('large.png', writePng(src))); await idle(page); const e = await engineOf(page), t = Date.now(), out = readPng((await save(page)).buffer)
  assert.deepEqual([out.w, out.h], [6000, 4000]); assert.equal(changedPixels(src, out).bad, 0); assert.equal(at(out, 10, 10)[3], 0); assert.equal(at(out, 3000, 2000)[3], 255)
  return `${e}; export ${((Date.now() - t) / 1000).toFixed(1)} s`
})

test('iPhone 14 layout: no sideways scrolling, controls reachable, full flow', async (b) => {
  const { page, log } = await open(b, { ...iPhone, defaultBrowserType: undefined })
  for (const r of ['', 'remove', 'transparent', 'replace', 'enhance', 'upscale', 'print', 'batch', 'projects', 'settings', 'help', 'studio']) {
    await page.evaluate((x) => { location.hash = '#/' + x }, r); await page.waitForTimeout(120)
    const { over, small } = await page.evaluate(() => ({ over: document.documentElement.scrollWidth - innerWidth, small: [...document.querySelectorAll('button, main a, select')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 32 && !e.closest('p')).map((e) => e.innerText || e.ariaLabel) }))
    assert.ok(over <= 0, `${r} overflows by ${over}px`); assert.deepEqual(small, [], `${r} has small targets`)
  }
  await add(page, asFile('sample.png', sample), 'remove'); await idle(page)
  assert.match(await engineOf(page), /Netp/); assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
  const out = readPng((await save(page)).buffer); assert.equal(at(out, 5, 5)[3], 0); assert.deepEqual(log.errors, [])
})

test('Without a usable graphics processor, Precision mode says so and uses Fast', async (b) => {
  if (useGpu) return 'SKIPPED: running with TEST_GPU=1'
  const { page } = await open(b, { quality: 'auto' })
  await page.evaluate(() => { location.hash = '#/remove' }); await page.locator('main').getByText('Precision', { exact: true }).click()
  await page.locator('main [data-testid=file]').setInputFiles(asFile('sample.png', sample)); await idle(page)
  assert.match(await engineOf(page), /Netp on CPU/); assert.match(await notice(page), /needs a browser with WebGPU/)
})

if (useGpu) test('Precision model runs on WebGPU', async (b) => {
  const { page } = await open(b, { quality: 'precision' })
  if (!(await page.evaluate(async () => !!(await navigator.gpu?.requestAdapter())?.features.has('shader-f16')))) return 'SKIPPED: no WebGPU with 16-bit floats here'
  await add(page, asFile('sample.png', sample)); await idle(page); const e = await engineOf(page); assert.match(e, /BiRefNet-lite on WebGPU/)
  const { buffer } = await save(page), out = readPng(buffer); keep('cutout-precision.png', buffer); assert.equal(at(out, 5, 5)[3], 0); assert.equal(at(out, 600, 700)[3], 255); assert.equal(changedPixels(readPng(sample), out).bad, 0)
  return e
})

const server = await serve(), browser = await launch()
for (const t of tests.filter((t) => !only || t.name.toLowerCase().includes(only.toLowerCase()))) {
  const t0 = Date.now(); let note = '', ok = true
  try { note = (await t.run(browser)) ?? '' } catch (e) { ok = false; note = String(e.message ?? e).slice(0, 700); const p = browser.contexts().at(-1)?.pages()[0]; await p?.screenshot({ path: `e2e/out/failed-${results.length}.png` }).catch(() => {}) }
  for (const c of browser.contexts()) await c.close()
  results.push(ok); console.log(`${ok ? 'PASS' : 'FAIL'}  ${t.name} (${((Date.now() - t0) / 1000).toFixed(1)} s)${note ? '\n      ' + note : ''}`)
}
console.log(`\n${results.filter(Boolean).length} of ${results.length} passed in ${browser.version()}`)
await browser.close(); await server.close(); process.exit(results.every(Boolean) ? 0 : 1)
