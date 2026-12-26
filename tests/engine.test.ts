import { inflateSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { encodePng, headerSize, readExif, safeName, sniff } from '../src/lib/codec'
import { enhance } from '../src/lib/enhance'
import { distanceTo } from '../src/lib/filters'
import { History, fillPolygon, paintSegment } from '../src/lib/history'
import { artworkMask, decontaminate, dropGhosts, effectiveMask, effectiveRect, findSubjects, maskBounds, refineMask } from '../src/lib/mask'
import { capability, chooseModel } from '../src/lib/model'
import { inspectPng, readPlainPng } from '../src/lib/png'
import { applyMask, composeRows, layoutOf, orient, placeFor, resample } from '../src/lib/render'
import { initialState, noEnhance, noMask, type Rgba } from '../src/lib/types'

const image = (w: number, h: number, f: (x: number, y: number) => number[]): Rgba => {
  const data = new Uint8ClampedArray(w * h * 4)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const c = f(x, y); data.set([c[0], c[1], c[2], c[3] ?? 255], (y * w + x) * 4) }
  return { data, w, h }
}
const px = (i: Rgba, x: number, y: number) => [...i.data.slice((y * i.w + x) * 4, (y * i.w + x) * 4 + 4)]
const noisy = (w: number, h: number) => { let s = 7; const r = () => (s = (s * 16807) % 2147483647) & 255; return image(w, h, () => [r(), r(), r()]) }
const collect = (rows: Iterable<Uint8ClampedArray>, w: number, h: number): Rgba => { const data = new Uint8ClampedArray(w * h * 4); let y = 0; for (const r of rows) data.set(r, y++ * w * 4); return { data, w, h } }

/** Independent PNG reader, so the encoder is not tested against itself. */
async function readPng(blob: Blob) {
  const b = Buffer.from(await blob.arrayBuffer())
  const idat: Buffer[] = [], chunks: Record<string, Buffer> = {}
  for (let p = 8; p < b.length;) { const n = b.readUInt32BE(p), t = b.toString('latin1', p + 4, p + 8), d = b.subarray(p + 8, p + 8 + n); if (t === 'IDAT') idat.push(d); else chunks[t] = d; p += n + 12 }
  const w = chunks.IHDR.readUInt32BE(0), h = chunks.IHDR.readUInt32BE(4), bpp = chunks.IHDR[9] === 6 ? 4 : 3, s = w * bpp
  const raw = inflateSync(Buffer.concat(idat)), out = new Uint8Array(s * h)
  for (let y = 0; y < h; y++) {
    const f = raw[y * (s + 1)]
    for (let i = 0; i < s; i++) {
      const a = i >= bpp ? out[y * s + i - bpp] : 0, u = y ? out[(y - 1) * s + i] : 0, c = y && i >= bpp ? out[(y - 1) * s + i - bpp] : 0
      const e = a + u - c, pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c)
      const add = f === 0 ? 0 : f === 1 ? a : f === 2 ? u : f === 3 ? (a + u) >> 1 : pa <= pb && pa <= pc ? a : pb <= pc ? u : c
      out[y * s + i] = raw[y * (s + 1) + 1 + i] + add
    }
  }
  return { w, h, bpp, data: out, chunks }
}

describe('PNG export', () => {
  it('is lossless, including RGB beside partial alpha, and stores DPI', async () => {
    const img = noisy(61, 37)
    for (let i = 3; i < img.data.length; i += 4) img.data[i] = (i * 13) & 255
    const rows = function* () { for (let y = 0; y < 37; y++) yield img.data.subarray(y * 61 * 4, (y + 1) * 61 * 4) }
    for (const fast of [false, true]) {
      const r = await readPng(await encodePng(rows(), 61, 37, true, { dpi: 300, fast }))
      expect([r.w, r.h, r.bpp]).toEqual([61, 37, 4])
      expect(Buffer.from(r.data).equals(Buffer.from(img.data))).toBe(true)
      expect(r.chunks.pHYs.readUInt32BE(0)).toBe(11811)
    }
  })
  it('keeps retained pixels byte-identical and writes no checkerboard or colour into removed areas', async () => {
    const src = noisy(40, 30), alpha = new Uint8Array(1200).fill(255)
    for (let i = 0; i < 400; i++) alpha[i] = 0
    const s = initialState(40, 30)
    const out = collect(composeRows(applyMask(src, alpha), s, placeFor(s, 40, 30), null, null), 40, 30)
    for (let i = 0; i < 1200; i++) {
      const q = [...out.data.slice(i * 4, i * 4 + 4)]
      expect(q).toEqual(i < 400 ? [0, 0, 0, 0] : [...src.data.slice(i * 4, i * 4 + 4)])
    }
  })
})

describe('artwork mode', () => {
  const inkOnWhite = image(80, 80, (x, y) => {
    const d = Math.hypot(x - 40, y - 40)
    if (d < 6) return [255, 255, 255] // white detail inside the design
    return d < 25 ? [10, 10, 10] : [255, 255, 255]
  })
  it('removes connected white but keeps white inside the design, and reports it', () => {
    const r = artworkMask(inkOnWhite)!
    expect(r.mask[0]).toBe(0); expect(r.mask[40 * 80 + 40]).toBe(255); expect(r.mask[40 * 80 + 55]).toBe(255)
    expect(r.enclosedAreas).toBe(1)
    expect(artworkMask(inkOnWhite, { clearEnclosed: true })!.mask[40 * 80 + 40]).toBe(0)
  })
  it('does the same for black on black', () => {
    const inv = image(80, 80, (x, y) => px(inkOnWhite, x, y).map((v, i) => (i < 3 ? 255 - v : v)))
    const r = artworkMask(inv)!
    expect(r.mask[0]).toBe(0); expect(r.mask[40 * 80 + 40]).toBe(255)
  })
  it('gives anti-aliased edges intermediate alpha', () => {
    const r = artworkMask(image(40, 40, (x, y) => (y < 5 || y > 34 || x > 34 || x < 20 ? [255, 255, 255] : x === 20 ? [128, 128, 128] : [0, 0, 0])))
    expect(r).not.toBeNull()
    const a = r!.mask[20 * 40 + 20]
    expect(a).toBeGreaterThan(100); expect(a).toBeLessThan(156)
  })
  it('declines photographs', () => expect(artworkMask(noisy(60, 60))).toBeNull())
})

describe('mask refinement', () => {
  it('follows the real edge in the photo and keeps interiors solid', () => {
    const W = 400, H = 300, edge = 171
    const src = image(W, H, (x) => (x < edge ? [30, 60, 160] : [220, 200, 40]))
    const pw = 40, ph = 30, prob = new Float32Array(pw * ph)
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) prob[y * pw + x] = Math.min(1, Math.max(0, (x - 16.5) / 2 + 0.5)) // coarse, blurry
    const m = refineMask(prob, pw, ph, src, { radius: 14, eps: 1e-4, workSize: 400 })
    const row = 150 * W
    expect(m[row + edge - 4]).toBeLessThan(40); expect(m[row + edge + 4]).toBeGreaterThan(215)
    expect(m[row + 20]).toBe(0); expect(m[row + 380]).toBe(255)
  })
})

describe('mask adjustments', () => {
  const W = 700, H = 600, mask = new Uint8Array(W * H)
  for (let y = 100; y < 550; y++) for (let x = 100; x < 500; x++) mask[y * W + x] = 255
  it('expands, contracts and feathers', () => {
    const grown = maskBounds(effectiveMask(mask, W, H, { ...noMask, expand: 5 }), W, H)!
    expect(grown).toEqual({ x: 95, y: 95, w: 410, h: 460 })
    expect(maskBounds(effectiveMask(mask, W, H, { ...noMask, expand: -5 }), W, H)).toEqual({ x: 105, y: 105, w: 390, h: 440 })
    const soft = effectiveMask(mask, W, H, { ...noMask, feather: 6 })
    expect(soft[300 * W + 100]).toBeGreaterThan(90); expect(soft[300 * W + 100]).toBeLessThan(170)
  })
  it('has no seams between processing strips', () => {
    const p = { ...noMask, feather: 8, smooth: 3, expand: 2 }
    expect(Buffer.from(effectiveMask(mask, W, H, p)).equals(Buffer.from(effectiveRect(mask, W, H, p, { x: 0, y: 0, w: W, h: H })))).toBe(true)
  })
  it('decontamination removes background tint from the edge only', () => {
    const img = image(60, 20, (x) => (x < 30 ? [255, 255, 255] : x === 30 ? [128, 128, 255 >> 1] : [0, 0, 0]))
    const a = new Uint8Array(1200)
    for (let i = 0; i < 1200; i++) { const x = i % 60; a[i] = x < 30 ? 0 : x === 30 ? 128 : 255 }
    const solid = px(img, 40, 10)
    decontaminate(img, a, 100)
    expect(px(img, 30, 10)[0]).toBeLessThan(20); expect(px(img, 40, 10)).toEqual(solid)
  })
  it('separates subjects', () => {
    const m = new Uint8Array(200 * 100)
    for (let y = 20; y < 80; y++) { for (let x = 10; x < 60; x++) m[y * 200 + x] = 255; for (let x = 120; x < 190; x++) m[y * 200 + x] = 255 }
    expect(findSubjects(m, 200, 100).items.length).toBe(2)
  })
})

describe('resampling and layout', () => {
  it('does not create halos around transparent edges', () => {
    const img = image(20, 20, (x) => (x < 10 ? [0, 0, 0, 0] : [200, 100, 50, 255]))
    for (const [w, h] of [[80, 80], [7, 7]]) {
      const o = resample(img, w, h)
      for (let i = 0; i < o.data.length; i += 4) if (o.data[i + 3] > 0) { expect(Math.abs(o.data[i] - 200)).toBeLessThan(3); expect(Math.abs(o.data[i + 2] - 50)).toBeLessThan(3) }
    }
  })
  it('rotates and flips correctly', () => {
    const img = image(3, 2, (x, y) => [x * 10, y * 10, 0])
    const base = { crop: { x: 0, y: 0, w: 3, h: 2 }, flipH: false, flipV: false }
    const r = orient(img, { ...base, rot: 90 })
    expect([r.w, r.h]).toEqual([2, 3]); expect(px(r, 1, 0)).toEqual(px(img, 0, 0)); expect(px(r, 0, 0)).toEqual(px(img, 0, 1))
    expect(px(orient(img, { ...base, rot: 270 }), 0, 2)).toEqual(px(img, 0, 0))
    expect(px(orient(img, { ...base, rot: 0, flipH: true }), 2, 1)).toEqual(px(img, 0, 1))
  })
  it('never stretches artwork on print canvases or odd output sizes', () => {
    const s = initialState(1000, 400)
    s.canvas = { mode: 'fixed', w: 4500, h: 5400, margin: 0 }
    const l = layoutOf(s)
    expect(l.subject).toEqual({ x: 0, y: 1800, w: 4500, h: 1800 })
    const p = placeFor(initialState(100, 100), 300, 100)
    expect(p.subject).toEqual({ x: 100, y: 0, w: 100, h: 100 })
  })
  it('draws opaque backgrounds, shadows and outlines', () => {
    const cut = image(40, 40, (x, y) => (x > 12 && x < 28 && y > 12 && y < 28 ? [200, 0, 0, 255] : [0, 0, 0, 0]))
    const s = initialState(40, 40)
    s.outline = { width: 4, color: '#00ff00' }
    let o = collect(composeRows(cut, s, placeFor(s, 40, 40), null, null), 40, 40)
    expect(px(o, 10, 20)).toEqual([0, 255, 0, 255]); expect(px(o, 2, 2)[3]).toBe(0); expect(px(o, 20, 20)).toEqual([200, 0, 0, 255])
    s.bg = { ...s.bg, type: 'solid', color: '#0000ff' }
    o = collect(composeRows(cut, s, placeFor(s, 40, 40), null, null), 40, 40)
    expect(px(o, 0, 0)).toEqual([0, 0, 255, 255])
  })
  it('measures distance exactly', () => {
    const m = new Uint8Array(100); m[0] = 1
    expect(distanceTo(m, 10, 10)[4 * 10 + 3]).toBeCloseTo(5, 5)
  })
})

describe('history and brushes', () => {
  it('restores the exact mask on undo and redo', () => {
    const W = 600, H = 600, mask = new Uint8Array(W * H).fill(255), h = new History<object>(mask, W, H, 1e9), st = {}
    h.begin(st)
    paintSegment(h, new Uint8Array(W * H), W, H, 100, 100, 400, 300, { target: 0, radius: 20, hardness: 0.8, opacity: 1 })
    h.commit('Erase', st)
    const after = mask.slice()
    expect(mask[200 * W + 250]).toBe(0); expect(mask[10]).toBe(255)
    h.undo(); expect(mask.every((v) => v === 255)).toBe(true)
    h.redo(); expect(Buffer.from(mask).equals(Buffer.from(after))).toBe(true)
  })
  it('does not build up opacity inside one stroke', () => {
    const mask = new Uint8Array(10000).fill(200), h = new History<number>(mask, 100, 100, 1e9), cover = new Uint8Array(10000)
    h.begin(0)
    for (let i = 0; i < 5; i++) paintSegment(h, cover, 100, 100, 50, 50, 50, 50, { target: 0, radius: 10, hardness: 1, opacity: 0.5 })
    expect(mask[5050]).toBe(100)
  })
  it('fills lasso areas', () => { let n = 0; fillPolygon([{ x: 2, y: 2 }, { x: 8, y: 2 }, { x: 8, y: 8 }, { x: 2, y: 8 }], 10, 10, () => n++); expect(n).toBe(36) })
})

describe('input checks', () => {
  it('identifies files by content', () => {
    expect(sniff(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, 0, 0, 0, 0]))).toBe('png')
    expect(sniff(new TextEncoder().encode('<svg xmlns="http://www">'))).toBe('unknown')
    expect(sniff(new Uint8Array([0, 0, 0, 24, ...new TextEncoder().encode('ftypheic0000mif1heic')]))).toBe('heic')
    expect(sniff(new Uint8Array(3))).toBe('unknown')
  })
  it('reads dimensions before decoding', () => {
    const b = new Uint8Array(33); b.set([0x89, 0x50, 0x4e, 0x47], 0); new DataView(b.buffer).setUint32(16, 60000); new DataView(b.buffer).setUint32(20, 60000)
    expect(headerSize(b, 'png')).toEqual({ w: 60000, h: 60000 })
    expect(headerSize(new Uint8Array(4), 'png')).toBeNull()
  })
  it('makes names safe and reads no EXIF from plain data', () => { expect(safeName('../../a:b*.png')).toBe('-..-a-b-'); expect(readExif(new Uint8Array([255, 216, 255, 217]))).toBeNull() })
})

describe('enhancement', () => {
  it('is off by default and never changes alpha', () => {
    const img = noisy(50, 50)
    expect(enhance(img, noEnhance)).toBe(img)
    const a = image(50, 50, (x, y) => [...px(img, x, y).slice(0, 3), x * 5]), e = enhance(a, { ...noEnhance, sharpen: 50, denoise: 40, detail: 30, contrast: 10 })
    for (let i = 3; i < e.data.length; i += 4) expect(e.data[i]).toBe(a.data[i])
  })
  it('reduces noise', () => {
    let s = 3
    const r = () => ((s = (s * 16807) % 2147483647) % 21) - 10
    const img = image(64, 64, () => { const n = r(); return [128 + n, 128 + n, 128 + n] })
    const dev = (i: Rgba) => { let v = 0; for (let k = 0; k < i.data.length; k += 4) v += (i.data[k] - 128) ** 2; return v }
    expect(dev(enhance(img, { ...noEnhance, denoise: 80 }))).toBeLessThan(dev(img) * 0.4)
  })
})

describe('model choice', () => {
  const adapter = (vendor: string, f16 = true) => ({ features: { has: (x: string) => f16 && x === 'shader-f16' }, info: { vendor } })
  const pick = (o: object) => chooseModel({ mode: 'auto', quality: 'auto', allowGpu: true, gpu: capability(adapter('nvidia')), mobile: false, ...o })
  it('is automatic only on strong graphics', () => {
    expect(pick({})).toBe('birefnet-lite')
    expect(pick({ gpu: capability(adapter('intel')) })).toBe('u2netp')
    expect(pick({ gpu: capability(adapter('')) })).toBe('u2netp')
    expect(pick({ mobile: true })).toBe('u2netp')
  })
  it('honours an explicit choice where the model can run', () => {
    expect(pick({ mode: 'precision', gpu: capability(adapter('intel')) })).toBe('birefnet-lite')
    expect(pick({ mode: 'precision', gpu: capability(null) })).toBe('u2netp')
    expect(pick({ mode: 'precision', gpu: capability(adapter('amd', false)) })).toBe('u2netp')
    expect(pick({ mode: 'precision', quality: 'fast' })).toBe('u2netp')
    expect(pick({ mode: 'precision', allowGpu: false })).toBe('u2netp')
  })
})

describe('exact PNG reader', () => {
  it('round-trips colour under partial alpha', async () => {
    const src = image(61, 47, (x, y) => [x * 4, y * 5, (x * y) & 255, (x * 7 + y) & 255])
    const file = new Uint8Array(await (await encodePng(collectRows(src), 61, 47, true)).arrayBuffer()), info = inspectPng(file)
    expect(info).toMatchObject({ complete: true, plain: true, w: 61, h: 47 })
    expect(Buffer.compare(Buffer.from((await readPlainPng(info)).data), Buffer.from(src.data))).toBe(0)
    expect(inspectPng(file.subarray(0, file.length - 20)).complete).toBe(false)
  })
})
function* collectRows(i: Rgba) { for (let y = 0; y < i.h; y++) yield i.data.subarray(y * i.w * 4, (y + 1) * i.w * 4) }

describe('ghost removal', () => {
  it('fades weak areas far from the subject and keeps weak areas next to it', () => {
    const p = Float32Array.from({ length: 100 * 100 }, (_, i) => { const x = i % 100; return x < 40 ? 0.95 : 0.3 }), q = dropGhosts(p, 100, 100)
    expect(q[5020]).toBeCloseTo(0.95); expect(q[5041]).toBeCloseTo(0.3); expect(q[5080]).toBe(0)
  })
})
