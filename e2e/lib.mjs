// Shared helpers for the browser tests. The PNG reader here is independent of the app's own encoder.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { deflateSync, inflateSync } from 'node:zlib'
import { chromium, devices } from 'playwright-core'
import { preview } from 'vite'

export const OUT = 'e2e/out', PORT = 4199, URL_ = `http://localhost:${PORT}/`
mkdirSync(OUT, { recursive: true })
export const iPhone = devices['iPhone 14']
export const serve = () => preview({ preview: { port: PORT, strictPort: true }, logLevel: 'error' })
/** Set TEST_GPU=1 to also test the Precision model. Off by default: it loads the graphics processor heavily. */
export const useGpu = process.env.TEST_GPU === '1'
/** Uses the installed Microsoft Edge or Google Chrome. Set BROWSER_CHANNEL=chrome to switch. */
export const launch = () => chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'msedge', args: useGpu ? [] : ['--disable-gpu', '--disable-features=WebGPU'] })

export async function open(browser, { quality = 'fast', ...ctx } = {}) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, acceptDownloads: true, ...ctx })
  await context.addInitScript((q) => { if (!localStorage.getItem('cutora-settings')) localStorage.setItem('cutora-settings', JSON.stringify({ quality: q })) }, quality)
  const page = await context.newPage(), log = { errors: [], external: [] }
  page.on('pageerror', (e) => log.errors.push(e.message))
  page.on('console', (m) => m.type() === 'error' && log.errors.push(m.text().slice(0, 300)))
  page.on('request', (r) => { if (!/^(http:\/\/localhost:4199|blob:|data:)/.test(r.url())) log.external.push(r.url()) })
  await page.goto(URL_)
  return { context, page, log }
}

const table = Uint32Array.from({ length: 256 }, (_, n) => { for (let k = 0; k < 8; k++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1; return n })
const crc = (b) => { let c = ~0; for (const x of b) c = table[(c ^ x) & 255] ^ (c >>> 8); return ~c >>> 0 }
export function writePng(img) {
  const chunk = (t, d) => { const b = Buffer.concat([Buffer.from(t), d]), o = Buffer.alloc(8); o.writeUInt32BE(d.length); o.writeUInt32BE(crc(b), 4); return Buffer.concat([o.subarray(0, 4), b, o.subarray(4)]) }
  const h = Buffer.alloc(13); h.writeUInt32BE(img.w); h.writeUInt32BE(img.h, 4); h[8] = 8; h[9] = 6
  const raw = Buffer.alloc((img.w * 4 + 1) * img.h)
  for (let y = 0; y < img.h; y++) Buffer.from(img.data.buffer, img.data.byteOffset + y * img.w * 4, img.w * 4).copy(raw, y * (img.w * 4 + 1) + 1)
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', h), chunk('IDAT', deflateSync(raw, { level: 3 })), chunk('IEND', Buffer.alloc(0))])
}
export function readPng(b) {
  if (b.readUInt32BE(0) !== 0x89504e47) throw new Error('Not a PNG')
  let w, h, ch, dpi = 0; const idat = [], chunks = []
  for (let p = 8; p < b.length;) {
    const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n)
    if (crc(b.subarray(p + 4, p + 8 + n)) !== b.readUInt32BE(p + 8 + n)) throw new Error('Bad CRC in ' + t)
    chunks.push(t)
    if (t === 'IHDR') { w = d.readUInt32BE(0); h = d.readUInt32BE(4); if (d[8] !== 8 || ![2, 6].includes(d[9]) || d[12]) throw new Error('Unexpected PNG type'); ch = d[9] === 6 ? 4 : 3 }
    if (t === 'IDAT') idat.push(d)
    if (t === 'pHYs') dpi = Math.round(d.readUInt32BE(0) * 0.0254)
    p += n + 12
  }
  const raw = inflateSync(Buffer.concat(idat)), row = w * ch, cur = Buffer.alloc(row * h), data = new Uint8Array(w * h * 4)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (row + 1)], o = y * row
    for (let x = 0; x < row; x++) {
      const a = x >= ch ? cur[o + x - ch] : 0, u = y ? cur[o + x - row] : 0, c = x >= ch && y ? cur[o + x - row - ch] : 0
      let q = 0
      if (f === 1) q = a; else if (f === 2) q = u; else if (f === 3) q = (a + u) >> 1
      else if (f === 4) { const e = a + u - c, pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c); q = pa <= pb && pa <= pc ? a : pb <= pc ? u : c }
      cur[o + x] = raw[y * (row + 1) + 1 + x] + q
    }
  }
  for (let i = 0; i < w * h; i++) { for (let k = 0; k < 3; k++) data[i * 4 + k] = cur[i * ch + k]; data[i * 4 + 3] = ch === 4 ? cur[i * ch + 3] : 255 }
  return { w, h, data, dpi, chunks }
}

export function image(w, h, f) { const data = new Uint8Array(w * h * 4); for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set(f(x, y), (y * w + x) * 4); return { w, h, data } }
export const asFile = (name, buffer, mimeType = 'image/png') => ({ name, mimeType, buffer })
/** Renders SVG to exact RGBA pixels with the browser. */
export async function svg(page, markup, w, h) {
  const b64 = await page.evaluate(async ([m, w, h]) => {
    const i = new Image(); i.src = 'data:image/svg+xml;base64,' + btoa(m); await i.decode()
    const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(i, 0, 0, w, h)
    const d = g.getImageData(0, 0, w, h).data; let s = ''; for (let k = 0; k < d.length; k += 32768) s += String.fromCharCode(...d.subarray(k, k + 32768)); return btoa(s)
  }, [markup, w, h])
  return { w, h, data: new Uint8Array(Buffer.from(b64, 'base64')) }
}

export async function add(page, file, route = '') {
  await page.evaluate((r) => { location.hash = '#/' + r }, route)
  const input = page.locator('main [data-testid=file]')
  await input.waitFor({ state: 'attached' })
  await input.setInputFiles(file)
}
export async function idle(page, timeout = 240000) {
  await page.waitForSelector('.studio .stage canvas', { timeout: 30000 })
  await page.waitForFunction(() => !document.querySelector('.busy'), null, { timeout })
  await page.waitForTimeout(250)
}
export const engineOf = (page) => page.evaluate(() => [...document.querySelectorAll('.props .hint')].map((x) => x.textContent).find((x) => x.startsWith('Last run'))?.slice(10))
export async function save(page, prepare) {
  await page.locator('.studio-top .btn.primary').click()
  const d = page.getByRole('dialog'); await d.waitFor()
  if (prepare) await prepare(d)
  await d.getByRole('button', { name: 'Create file' }).click()
  const get = d.getByRole('button', { name: /^Download/ }); await get.waitFor({ timeout: 240000 })
  const [dl] = await Promise.all([page.waitForEvent('download'), get.click()])
  const buffer = readFileSync(await dl.path())
  await page.keyboard.press('Escape'); await d.waitFor({ state: 'detached' })
  return { buffer, name: dl.suggestedFilename() }
}
export const keep = (name, buffer) => writeFileSync(`${OUT}/${name}`, buffer)
