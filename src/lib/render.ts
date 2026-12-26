import { boxBlur, clamp, distanceTo, gaussian } from './filters'
import type { Background, DocState, Kernel, Rect, Rgba } from './types'

/**
 * One renderer for previews and exports. It works row by row on plain buffers,
 * so exports are not limited by the browser's maximum canvas size, and pixels
 * that are fully kept at 1:1 are copied byte for byte.
 */

/* ------------------------------------------------ geometry */

export const orientedSize = (s: DocState) =>
  s.rot % 180 === 0 ? { w: s.crop.w, h: s.crop.h } : { w: s.crop.h, h: s.crop.w }

export interface Layout { canvasW: number; canvasH: number; subject: Rect; artworkScale: number }

/** Where the subject sits on the canvas, in canvas pixels, always proportional. */
export function layoutOf(s: DocState): Layout {
  const o = orientedSize(s)
  const fixed = s.canvas.mode === 'fixed'
  const canvasW = fixed ? s.canvas.w : o.w, canvasH = fixed ? s.canvas.h : o.h
  let k = s.subject.scale / 100
  if (fixed) {
    const m = (Math.min(canvasW, canvasH) * s.canvas.margin) / 100
    k *= Math.min((canvasW - 2 * m) / o.w, (canvasH - 2 * m) / o.h)
  }
  const w = Math.max(1, Math.round(o.w * k)), h = Math.max(1, Math.round(o.h * k))
  return {
    canvasW, canvasH, artworkScale: k,
    subject: { x: Math.round((canvasW - w) / 2 + s.subject.dx * canvasW), y: Math.round((canvasH - h) / 2 + s.subject.dy * canvasH), w, h },
  }
}

/** Crop, then rotate clockwise, then flip. */
export function orient(src: Rgba, s: Pick<DocState, 'crop' | 'rot' | 'flipH' | 'flipV'>): Rgba {
  const { crop: c, rot, flipH, flipV } = s
  if (c.x === 0 && c.y === 0 && c.w === src.w && c.h === src.h && rot === 0 && !flipH && !flipV) return src
  const w = rot % 180 ? c.h : c.w, h = rot % 180 ? c.w : c.h
  const a = new Uint32Array(src.data.buffer, src.data.byteOffset, src.w * src.h)
  const out = new Uint32Array(w * h)
  for (let y = 0; y < h; y++) {
    const v = flipV ? h - 1 - y : y
    for (let x = 0; x < w; x++) {
      const u = flipH ? w - 1 - x : x
      let sx: number, sy: number
      if (rot === 0) { sx = u; sy = v }
      else if (rot === 90) { sx = v; sy = c.h - 1 - u }
      else if (rot === 180) { sx = c.w - 1 - u; sy = c.h - 1 - v }
      else { sx = c.w - 1 - v; sy = u }
      out[y * w + x] = a[(c.y + sy) * src.w + c.x + sx]
    }
  }
  return { data: new Uint8ClampedArray(out.buffer), w, h }
}

/* ------------------------------------------------ alpha-aware resampling */

const cubic = (C: number) => (x: number) => {
  x = Math.abs(x)
  if (x < 1) return (2 - C) * x * x * x + (C - 3) * x * x + 1
  if (x < 2) return -C * x * x * x + 5 * C * x * x - 8 * C * x + 4 * C
  return 0
}
const sinc = (x: number) => (x === 0 ? 1 : Math.sin(Math.PI * x) / (Math.PI * x))
const KERNELS: Record<Kernel, { r: number; f: (x: number) => number }> = {
  photo: { r: 3, f: (x) => (Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0) },
  print: { r: 3, f: (x) => (Math.abs(x) < 3 ? sinc(x) * sinc(x / 3) : 0) },
  illustration: { r: 2, f: cubic(0.5) },
  anime: { r: 2, f: cubic(0.6) },
  graphic: { r: 2, f: cubic(0.7) },
  text: { r: 2, f: cubic(0.85) },
}

function weights(from: number, to: number, kernel: Kernel) {
  const { r, f } = KERNELS[kernel]
  const ratio = from / to, s = Math.max(1, ratio), sup = r * s
  const list: { start: number; w: Float32Array }[] = []
  for (let i = 0; i < to; i++) {
    const c = (i + 0.5) * ratio - 0.5
    const a = Math.max(0, Math.ceil(c - sup)), b = Math.min(from - 1, Math.floor(c + sup))
    const w = new Float32Array(b - a + 1)
    let sum = 0
    for (let j = a; j <= b; j++) sum += w[j - a] = f((j - c) / s)
    for (let j = 0; j < w.length; j++) w[j] /= sum || 1
    list.push({ start: a, w })
  }
  return list
}

/** Yields destination rows. Colour is weighted by alpha, which prevents dark or light halos. */
export function* resampleRows(src: Rgba, dw: number, dh: number, kernel: Kernel = 'photo'): Generator<Uint8ClampedArray> {
  if (dw === src.w && dh === src.h) {
    for (let y = 0; y < dh; y++) yield src.data.subarray(y * dw * 4, (y + 1) * dw * 4)
    return
  }
  const wx = weights(src.w, dw, kernel), wy = weights(src.h, dh, kernel)
  const cache = new Map<number, Float32Array>()
  const horizontal = (sy: number) => {
    const out = new Float32Array(dw * 4), o = sy * src.w * 4, d = src.data
    for (let x = 0; x < dw; x++) {
      const { start, w } = wx[x]
      let r = 0, g = 0, b = 0, a = 0
      for (let j = 0, p = o + start * 4; j < w.length; j++, p += 4) {
        const al = d[p + 3]
        if (al === 0) continue
        const k = w[j] * al
        r += d[p] * k; g += d[p + 1] * k; b += d[p + 2] * k; a += k
      }
      const q = x * 4
      out[q] = r; out[q + 1] = g; out[q + 2] = b; out[q + 3] = a
    }
    return out
  }
  const acc = new Float32Array(dw * 4)
  for (let y = 0; y < dh; y++) {
    const { start, w } = wy[y]
    for (const k of cache.keys()) if (k < start) cache.delete(k)
    acc.fill(0)
    for (let j = 0; j < w.length; j++) {
      let line = cache.get(start + j)
      if (!line) cache.set(start + j, (line = horizontal(start + j)))
      const k = w[j]
      for (let i = 0; i < acc.length; i++) acc[i] += line[i] * k
    }
    const row = new Uint8ClampedArray(dw * 4)
    for (let i = 0; i < acc.length; i += 4) {
      const a = acc[i + 3]
      if (a < 0.5) continue
      row[i] = acc[i] / a; row[i + 1] = acc[i + 1] / a; row[i + 2] = acc[i + 2] / a; row[i + 3] = a
    }
    yield row
  }
}

export function resample(src: Rgba, dw: number, dh: number, kernel: Kernel = 'photo'): Rgba {
  const data = new Uint8ClampedArray(dw * dh * 4)
  let y = 0
  for (const row of resampleRows(src, dw, dh, kernel)) data.set(row, y++ * dw * 4)
  return { data, w: dw, h: dh }
}

/* ------------------------------------------------ backgrounds */

export const hex = (c: string): [number, number, number] => {
  const m = /^#?([0-9a-f]{6})$/i.exec(c.trim())
  const n = m ? parseInt(m[1], 16) : 0xffffff
  return [n >> 16, (n >> 8) & 255, n & 255]
}
const smooth = (a: number, b: number, v: number) => { const t = clamp((v - a) / (b - a), 0, 1); return t * t * (3 - 2 * t) }

type Shader = (x: number, y: number, o: Float32Array) => void

function backgroundShader(bg: Background, W: number, H: number, photo: Rgba | null): Shader | null {
  if (bg.type === 'transparent') return null
  const A = hex(bg.color), B = hex(bg.color2)
  const br = bg.brightness * 1.27, al = clamp(bg.opacity / 100, 0, 1)
  const put = (o: Float32Array, r: number, g: number, b: number) => { o[0] = clamp(r + br, 0, 255); o[1] = clamp(g + br, 0, 255); o[2] = clamp(b + br, 0, 255); o[3] = al }
  const shade = (o: Float32Array, c: number[], k: number) => put(o, c[0] * k, c[1] * k, c[2] * k)
  const soft = 0.02 + (bg.blur / 100) * 0.3
  switch (bg.type) {
    case 'solid': return (_x, _y, o) => put(o, A[0], A[1], A[2])
    case 'gradient': {
      const t = (bg.angle * Math.PI) / 180, cx = Math.cos(t), cy = Math.sin(t), len = Math.abs(W * cx) + Math.abs(H * cy)
      return (x, y, o) => { const k = clamp(((x - W / 2) * cx + (y - H / 2) * cy) / len + 0.5, 0, 1); put(o, A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k) }
    }
    case 'studio': // seamless paper sweep with a key light
      return (x, y, o) => {
        const u = x / W - 0.5, v = y / H, floor = smooth(0.62 - soft, 0.78 + soft, v)
        const light = Math.exp(-(u * u * 3.2 + (v - 0.38) ** 2 * 3.6))
        shade(o, A, (0.72 + 0.3 * light) * (1 - floor * 0.1) + floor * 0.06 * Math.exp(-u * u * 6))
      }
    case 'minimal': // wall and tabletop with soft window light
      return (x, y, o) => {
        const u = x / W, v = y / H, t = smooth(0.7 - soft / 6, 0.7 + soft / 6, v)
        const beam = smooth(0.15, 0.5, u + v * 0.35) * (1 - smooth(0.62, 0.95, u + v * 0.35)) * (1 - t)
        const k = 0.93 + beam * 0.09 + t * 0.03
        put(o, (A[0] + (B[0] - A[0]) * t) * k, (A[1] + (B[1] - A[1]) * t) * k, (A[2] + (B[2] - A[2]) * t) * k)
      }
    case 'product': // round plinth in front of a graded wall
      return (x, y, o) => {
        const s = Math.min(W, H), u = (x - W / 2) / s, v = (y - H * 0.84) / s
        const top = 1 - smooth(1 - soft / 2, 1 + soft / 2, Math.hypot(u / 0.42, v / 0.1))
        const side = v > 0 && Math.abs(u) < 0.42 ? 1 - smooth(1 - soft / 2, 1 + soft / 2, Math.abs(u) / 0.42) : 0
        const wall = 0.8 + 0.22 * Math.exp(-(u * u * 3 + (y / H - 0.42) ** 2 * 4))
        const k = side * (1 - top)
        const l = 0.78 + 0.16 * Math.cos(clamp(u / 0.42, -1, 1) * 1.3 - 0.4)
        put(o,
          (A[0] * wall * (1 - k) + B[0] * l * k) * (1 - top) + B[0] * 1.04 * top,
          (A[1] * wall * (1 - k) + B[1] * l * k) * (1 - top) + B[1] * 1.04 * top,
          (A[2] * wall * (1 - k) + B[2] * l * k) * (1 - top) + B[2] * 1.04 * top)
      }
    case 'abstract': {
      const f = 1 / (0.05 + soft * 0.5)
      const blobs = [[0.18, 0.2, 1], [0.86, 0.3, 0.7], [0.3, 0.88, 0.8], [0.8, 0.92, 0.55]]
      return (x, y, o) => {
        const u = x / W, v = y / H
        let k = 0
        for (const [bx, by, q] of blobs) k += q * Math.exp(-((u - bx) ** 2 + (v - by) ** 2) * f)
        k = clamp(k, 0, 1)
        put(o, A[0] + (B[0] - A[0]) * k, A[1] + (B[1] - A[1]) * k, A[2] + (B[2] - A[2]) * k)
      }
    }
    case 'photo': {
      if (!photo) return (_x, _y, o) => put(o, A[0], A[1], A[2])
      const k = Math.max(W / photo.w, H / photo.h) * (bg.zoom / 100)
      const dw = photo.w * k, dh = photo.h * k
      let img = photo
      const cap = bg.blur > 0 ? 1200 : 6000
      const q = Math.min(1, k, cap / Math.max(photo.w, photo.h))
      if (q < 1) img = resample(photo, Math.max(1, Math.round(photo.w * q)), Math.max(1, Math.round(photo.h * q)))
      if (bg.blur > 0) {
        const r = (bg.blur / 100) * 0.05 * Math.max(img.w, img.h), n = img.w * img.h
        const data = new Uint8ClampedArray(n * 4).fill(255)
        for (let c = 0; c < 3; c++) {
          const f = new Float32Array(n)
          for (let i = 0; i < n; i++) f[i] = img.data[i * 4 + c]
          const g = gaussian(f, img.w, img.h, r)
          for (let i = 0; i < n; i++) data[i * 4 + c] = g[i]
        }
        img = { data, w: img.w, h: img.h }
      }
      const ox = (W - dw) / 2 + (bg.x / 100) * (dw - W) / 2, oy = (H - dh) / 2 + (bg.y / 100) * (dh - H) / 2
      const d = img.data, iw = img.w, ih = img.h
      return (x, y, o) => {
        const fx = clamp(((x + 0.5 - ox) / dw) * iw - 0.5, 0, iw - 1), fy = clamp(((y + 0.5 - oy) / dh) * ih - 0.5, 0, ih - 1)
        const x0 = fx | 0, y0 = fy | 0, x1 = Math.min(iw - 1, x0 + 1), y1 = Math.min(ih - 1, y0 + 1), tx = fx - x0, ty = fy - y0
        const a = (y0 * iw + x0) * 4, b = (y0 * iw + x1) * 4, c = (y1 * iw + x0) * 4, e = (y1 * iw + x1) * 4
        const m = (i: number) => (d[a + i] * (1 - tx) + d[b + i] * tx) * (1 - ty) + (d[c + i] * (1 - tx) + d[e + i] * tx) * ty
        put(o, m(0), m(1), m(2))
      }
    }
  }
}

/* ------------------------------------------------ composition */

export interface Placement { outW: number; outH: number; subject: Rect; unit: number }

/** Fits the document canvas inside the requested output without ever stretching it. */
export function placeFor(s: DocState, outW: number, outH: number): Placement {
  const l = layoutOf(s)
  const k = Math.min(outW / l.canvasW, outH / l.canvasH)
  const ox = (outW - l.canvasW * k) / 2, oy = (outH - l.canvasH * k) / 2
  return {
    outW, outH, unit: k,
    subject: {
      x: Math.round(ox + l.subject.x * k), y: Math.round(oy + l.subject.y * k),
      w: Math.max(1, Math.round(l.subject.w * k)), h: Math.max(1, Math.round(l.subject.h * k)),
    },
  }
}

const sampler = (map: Float32Array, mw: number, mh: number, k: number) => (x: number, y: number) => {
  const fx = (x + 0.5) * k - 0.5, fy = (y + 0.5) * k - 0.5
  if (fx < -1 || fy < -1 || fx > mw || fy > mh) return 0
  const cx = clamp(fx, 0, mw - 1), cy = clamp(fy, 0, mh - 1), x0 = cx | 0, y0 = cy | 0
  const x1 = Math.min(mw - 1, x0 + 1), y1 = Math.min(mh - 1, y0 + 1), tx = cx - x0, ty = cy - y0
  return (map[y0 * mw + x0] * (1 - tx) + map[y0 * mw + x1] * tx) * (1 - ty) + (map[y1 * mw + x0] * (1 - tx) + map[y1 * mw + x1] * tx) * ty
}

/** Subject alpha drawn onto a reduced copy of the output canvas (0..1). */
function reducedAlpha(cut: Rgba, p: Placement, maxSide: number) {
  const k = Math.min(1, maxSide / Math.max(p.outW, p.outH))
  const w = Math.max(1, Math.round(p.outW * k)), h = Math.max(1, Math.round(p.outH * k))
  const map = new Float32Array(w * h)
  const sw = Math.max(1, Math.round(p.subject.w * k)), sh = Math.max(1, Math.round(p.subject.h * k))
  const ox = Math.round(p.subject.x * k), oy = Math.round(p.subject.y * k)
  let y = 0
  for (const row of resampleRows(cut, sw, sh, 'illustration')) {
    const yy = oy + y++
    if (yy < 0 || yy >= h) continue
    for (let x = Math.max(0, -ox); x < sw && ox + x < w; x++) map[yy * w + ox + x] = row[x * 4 + 3] / 255
  }
  return { map, w, h, k }
}

/** `cut` is the oriented subject with its final alpha. Yields RGBA rows of the finished image. */
export function* composeRows(cut: Rgba, s: DocState, p: Placement, photo: Rgba | null, matte: string | null): Generator<Uint8ClampedArray> {
  const { outW: W, outH: H, subject: R } = p
  const bg = backgroundShader(s.bg, W, H, photo)
  const flat = matte ? hex(matte) : null
  let shadow: ((x: number, y: number) => number) | null = null
  let outline: ((x: number, y: number) => number) | null = null
  const size = Math.min(W, H)
  if (s.shadow.intensity > 0) {
    const m = reducedAlpha(cut, p, 900)
    const blur = gaussian(m.map, m.w, m.h, (s.shadow.softness / 100) * 0.06 * Math.min(m.w, m.h) + 0.5)
    const at = sampler(blur, m.w, m.h, m.k)
    const t = (s.shadow.angle * Math.PI) / 180, d = (s.shadow.distance / 100) * 0.25 * size, i = s.shadow.intensity / 100
    const dx = Math.cos(t) * d, dy = Math.sin(t) * d
    shadow = (x, y) => at(x - dx, y - dy) * i
  }
  const lineW = s.outline.width * p.unit
  if (lineW > 0) {
    const m = reducedAlpha(cut, p, 2200)
    const inside = new Uint8Array(m.map.length)
    for (let i = 0; i < inside.length; i++) inside[i] = m.map[i] > 0.5 ? 1 : 0
    const at = sampler(distanceTo(inside, m.w, m.h), m.w, m.h, m.k)
    outline = (x, y) => clamp(lineW - at(x, y) / m.k + 0.5, 0, 1)
  }
  const oc = hex(s.outline.color)
  const rows = resampleRows(cut, R.w, R.h, s.kernel)
  for (let skip = 0; skip < Math.min(R.h, Math.max(0, -R.y)); skip++) rows.next()
  const px = new Float32Array(4)
  const plain = !bg && !shadow && !outline && !flat
  for (let y = 0; y < H; y++) {
    const row = new Uint8ClampedArray(W * 4)
    const sub = y >= R.y && y < R.y + R.h ? (rows.next().value as Uint8ClampedArray | undefined) : undefined
    if (plain) {
      if (sub) for (let x = Math.max(0, R.x); x < Math.min(W, R.x + R.w); x++) {
        const q = (x - R.x) * 4, a = sub[q + 3]
        if (a) { const o = x * 4; row[o] = sub[q]; row[o + 1] = sub[q + 1]; row[o + 2] = sub[q + 2]; row[o + 3] = a }
      }
      yield row
      continue
    }
    for (let x = 0; x < W; x++) {
      const o = x * 4, q = (x - R.x) * 4
      const sa = sub && x >= R.x && x < R.x + R.w ? sub[q + 3] : 0
      if (sa === 255) { row[o] = sub![q]; row[o + 1] = sub![q + 1]; row[o + 2] = sub![q + 2]; row[o + 3] = 255; continue }
      let r = 0, g = 0, b = 0, a = 0 // premultiplied
      if (flat) { r = flat[0]; g = flat[1]; b = flat[2]; a = 1 }
      const over = (R1: number, G1: number, B1: number, A1: number) => { const k = 1 - A1; r = R1 * A1 + r * k; g = G1 * A1 + g * k; b = B1 * A1 + b * k; a = A1 + a * k }
      if (bg) { bg(x, y, px); over(px[0], px[1], px[2], px[3]) }
      if (shadow) { const v = shadow(x, y); if (v > 0.002) over(0, 0, 0, v) }
      if (outline) { const v = outline(x, y); if (v > 0) over(oc[0], oc[1], oc[2], v) }
      if (sa) over(sub![q], sub![q + 1], sub![q + 2], sa / 255)
      if (a > 0) { row[o] = r / a; row[o + 1] = g / a; row[o + 2] = b / a; row[o + 3] = a * 255 }
    }
    yield row
  }
}

/** Multiplies the source's own alpha by the mask into a new image. */
export function applyMask(src: Rgba, alpha: Uint8Array): Rgba {
  const data = src.data.slice()
  for (let i = 0, p = 3; i < alpha.length; i++, p += 4) data[p] = data[p] === 255 ? alpha[i] : Math.round((data[p] * alpha[i]) / 255)
  return { data, w: src.w, h: src.h }
}

export { boxBlur }
