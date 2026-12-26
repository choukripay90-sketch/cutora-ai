// Measures cutout quality on drawn scenes whose exact transparency is known.
// Each scene is a subject layer over a backdrop. The subject layer's own alpha is the ground truth;
// the app only ever sees the flattened image. Results are read from the exported PNG's alpha.
// Run: npm run eval  (TEST_GPU=1 also measures the Precision model)
import { mkdirSync, writeFileSync } from 'node:fs'
import { add, asFile, engineOf, idle, launch, open, OUT, readPng, save, serve, svg, useGpu, writePng } from './lib.mjs'

const W = 960, H = 960, wrap = (x) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 960" width="${W}" height="${H}">${x}</svg>`
const grad = (id, a, b, v = 1) => `<linearGradient id="${id}" x2="${v ? 0 : 1}" y2="${v ? 1 : 0}"><stop stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient>`
const room = (a, b, c) => `<defs>${grad('r', a, b)}</defs><rect width="960" height="960" fill="url(#r)"/><rect y="700" width="960" height="260" fill="${c}"/>`
const flat = (c) => `<rect width="960" height="960" fill="${c}"/>`
let seed = 11; const rnd = () => (seed = (seed * 48271) % 2147483647) / 2147483647
const hairs = (cx, cy, r, len, color, n = 420) => Array.from({ length: n }, () => { const a = rnd() * 6.283, l = r + len * (0.4 + rnd() * 0.6), b = a + (rnd() - 0.5) * 0.25; return `<path d="M${cx + Math.cos(a) * r * 0.9} ${cy + Math.sin(a) * r * 0.9}L${cx + Math.cos(b) * l} ${cy + Math.sin(b) * l}" stroke="${color}" stroke-width="2"/>` }).join('')
const person = (x = 0, s = 1, coat = '#2f4a7a') => `<g transform="translate(${480 + x} 960) scale(${s}) translate(-480 -960)"><path d="M250 960c0-230 90-300 230-300s230 70 230 300z" fill="${coat}"/><rect x="430" y="560" width="100" height="130" rx="40" fill="#d79c78"/><ellipse cx="480" cy="430" rx="125" ry="160" fill="#e6b08c"/><path d="M345 430c-20-190 60-240 140-240s160 60 130 250c-20-90-60-130-130-130s-120 30-140 120z" fill="#3a2418"/><circle cx="435" cy="430" r="12" fill="#222"/><circle cx="525" cy="430" r="12" fill="#222"/><path d="M440 510q40 30 80 0" stroke="#a4503f" stroke-width="8" fill="none"/></g>`
const bottle = (a, b, x = 480) => `<defs>${grad('b' + x, a, b, 0)}</defs><g transform="translate(${x - 480})"><rect x="440" y="170" width="80" height="60" rx="10" fill="#333"/><path d="M445 230h70v90c60 30 85 70 85 130v330q0 40-40 40H400q-40 0-40-40V450c0-60 25-100 85-130z" fill="url(#b${x})"/><rect x="360" y="520" width="240" height="150" fill="#f6f0df"/><path d="M400 570h160M400 610h120" stroke="#444" stroke-width="12"/></g>`
const ring = `<path fill-rule="evenodd" d="M480 200a280 280 0 1 0 .1 0zM480 330a150 150 0 1 1-.1 0z" fill="#e2a33b"/><circle cx="480" cy="480" r="215" fill="none" stroke="#fff3c9" stroke-width="26" stroke-dasharray="50 30"/>`
const logo = `<circle cx="480" cy="400" r="210" fill="#c62f3b"/><path d="M380 400l70 80 140-160" stroke="#fff" stroke-width="42" fill="none"/><text x="480" y="760" font-family="Arial" font-weight="700" font-size="130" text-anchor="middle" fill="#1b1b1b">NORTH</text><path d="M200 810h560" stroke="#1b1b1b" stroke-width="3"/>`
const line = `<g fill="none" stroke="#161616" stroke-width="5"><circle cx="480" cy="420" r="220"/><path d="M300 700q180 90 360 0M400 380v40M560 380v40M400 500q80 70 160 0M480 640v200"/></g>`

const SCENES = [
  { id: 'person', mode: 'Portrait', bg: room('#cfe3ea', '#8fb3bf', '#6d8b74'), fg: person() },
  { id: 'person-same-tone', mode: 'Portrait', bg: room('#d9b08f', '#c79674', '#a87858'), fg: person(0, 1, '#b98261') },
  { id: 'fur', mode: 'Portrait', bg: room('#7fa6c9', '#a9c4d8', '#7a9468'), fg: hairs(480, 500, 230, 80, '#7a4a25') + `<circle cx="480" cy="500" r="232" fill="#8a552c"/><circle cx="400" cy="460" r="24" fill="#111"/><circle cx="560" cy="460" r="24" fill="#111"/><ellipse cx="480" cy="560" rx="50" ry="34" fill="#2a1710"/>` },
  { id: 'bottle', mode: 'Product', bg: room('#f1ede4', '#d8d0c0', '#b7a78d'), fg: bottle('#1f6f54', '#0d3a2b') },
  { id: 'white-on-white', mode: 'Product', bg: room('#ffffff', '#f3f3f3', '#ececec'), fg: bottle('#ffffff', '#d5d5d5') },
  { id: 'ring-with-hole', mode: 'Product', bg: room('#33475b', '#22303d', '#1a242e'), fg: ring },
  { id: 'two-subjects', mode: 'Multiple', bg: room('#e9d9f2', '#c5b3d6', '#8d7aa3'), fg: bottle('#c4442f', '#7c2415', 270) + bottle('#2f6fc4', '#173f78', 690) },
  { id: 'logo-on-white', mode: 'Artwork', bg: flat('#ffffff'), fg: logo },
  { id: 'line-art', mode: 'Artwork', bg: flat('#f4efe3'), fg: line },
  { id: 'line-art-cleared', clear: true, mode: 'Artwork', bg: flat('#f4efe3'), fg: line },
]

const over = (fg, bg) => { const d = new Uint8Array(fg.data.length); for (let i = 0; i < d.length; i += 4) { const a = fg.data[i + 3] / 255; for (let k = 0; k < 3; k++) d[i + k] = Math.round(fg.data[i + k] * a + bg.data[i + k] * (1 - a)); d[i + 3] = 255 } return { w: fg.w, h: fg.h, data: d } }
function score(gt, out) {
  let inter = 0, union = 0, abs = 0, edge = 0, edgeN = 0
  for (let i = 3; i < gt.data.length; i += 4) {
    const g = gt.data[i], p = out.data[i], d = Math.abs(g - p) / 255
    if (g > 127 && p > 127) inter++; if (g > 127 || p > 127) union++
    abs += d
    const x = ((i - 3) / 4) % gt.w, y = Math.floor((i - 3) / 4 / gt.w), near = (dx, dy) => { const u = x + dx, v = y + dy; return u >= 0 && v >= 0 && u < gt.w && v < gt.h && Math.abs(gt.data[(v * gt.w + u) * 4 + 3] - g) > 100 }
    if ((g > 0 && g < 255) || near(6, 0) || near(-6, 0) || near(0, 6) || near(0, -6)) { edge += d; edgeN++ }
  }
  return { iou: inter / union, mae: abs / (gt.w * gt.h), edge: edge / edgeN }
}

mkdirSync(OUT + '/eval', { recursive: true })
const server = await serve(), browser = await launch(), rows = []
for (const quality of useGpu ? ['fast', 'precision'] : ['fast']) for (const s of SCENES) {
  if (quality === 'precision' && s.mode === 'Artwork') continue
  const { page, context } = await open(browser, { quality })
  const fg = await svg(page, wrap(s.fg), W, H), flatImage = over(fg, await svg(page, wrap(s.bg), W, H))
  await page.evaluate(() => { location.hash = '#/remove' }); await page.locator('main').getByText(s.mode, { exact: true }).click()
  await page.locator('main [data-testid=file]').setInputFiles(asFile(s.id + '.png', writePng(flatImage)))
  let r = { scene: s.id, mode: s.mode, engine: '' }
  try { await idle(page); r.engine = await engineOf(page); if (!r.engine) throw new Error(await page.locator('.notice').innerText()); if (s.clear) { await page.getByRole('button', { name: /Also clear/ }).click(); await idle(page); r.mode += ' + clear enclosed' } const { buffer } = await save(page); writeFileSync(`${OUT}/eval/${s.id}-${quality}.png`, buffer); Object.assign(r, score(fg, readPng(buffer))) } catch (e) { r.error = String(e.message).slice(0, 120) }
  rows.push(r); console.log(r.scene.padEnd(18), s.mode.padEnd(9), r.error ?? `IoU ${r.iou.toFixed(3)}  MAE ${r.mae.toFixed(4)}  edge error ${r.edge.toFixed(3)}  ${r.engine}`)
  await context.close()
}
writeFileSync(`${OUT}/eval/results.json`, JSON.stringify({ browser: browser.version(), rows }, null, 1))
await browser.close(); await server.close(); process.exit(0)
