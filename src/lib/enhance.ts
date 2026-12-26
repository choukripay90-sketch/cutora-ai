import { boxBlur, clamp, gaussian } from './filters'
import type { EnhanceParams, Rgba } from './types'
import { noEnhance } from './types'

/** Classic, deterministic image processing. Nothing here generates new detail. */
export const PRESETS: { id: string; name: string; note: string; params: EnhanceParams }[] = [
  { id: 'preserve', name: 'Original-preserving', note: 'Barely-there cleanup, maximum fidelity', params: { ...noEnhance, sharpen: 12, denoise: 8 } },
  { id: 'natural', name: 'Natural', note: 'Realistic improvement', params: { ...noEnhance, contrast: 8, saturation: 6, whiteBalance: 25, sharpen: 25, detail: 18, denoise: 15 } },
  { id: 'pro', name: 'Professional', note: 'Stronger, fully adjustable', params: { ...noEnhance, contrast: 16, saturation: 12, whiteBalance: 45, sharpen: 45, detail: 40, denoise: 25, dejpeg: 30 } },
]

export const isNeutral = (p: EnhanceParams) => (Object.keys(noEnhance) as (keyof EnhanceParams)[]).every((k) => p[k] === 0)

export const scaleParams = (p: EnhanceParams, k: number): EnhanceParams =>
  Object.fromEntries(Object.entries(p).map(([a, v]) => [a, clamp(Math.round(v * k), -100, 100)])) as unknown as EnhanceParams

/** Per-channel gains that would neutralise the average colour (grey-world, limited). */
export function whiteBalanceGains(img: Rgba): [number, number, number] {
  let r = 0, g = 0, b = 0, n = 0
  const step = Math.max(1, Math.floor((img.w * img.h) / 200000)) * 4
  for (let p = 0; p < img.data.length; p += step) {
    if (img.data[p + 3] < 128) continue
    const mx = Math.max(img.data[p], img.data[p + 1], img.data[p + 2])
    const mn = Math.min(img.data[p], img.data[p + 1], img.data[p + 2])
    if (mx > 250 || mx < 8 || mx - mn > 110) continue // clipped or strongly coloured
    r += img.data[p]; g += img.data[p + 1]; b += img.data[p + 2]; n++
  }
  if (n < 50) return [1, 1, 1]
  const avg = (r + g + b) / 3
  return [clamp(avg / r, 0.75, 1.35), clamp(avg / g, 0.75, 1.35), clamp(avg / b, 0.75, 1.35)]
}

/** Smooths small steps on the 8x8 JPEG grid only; real edges exceed the threshold and are kept. */
function deblock(img: Rgba, amount: number) {
  const { data, w, h } = img
  const limit = 4 + amount * 0.18, k = amount / 100
  const fix = (p1: number, p0: number, q0: number, q1: number) => {
    for (let c = 0; c < 3; c++) {
      const d = data[q0 + c] - data[p0 + c]
      if (d === 0 || Math.abs(d) > limit) continue
      if (Math.abs(data[p0 + c] - data[p1 + c]) > limit / 2 || Math.abs(data[q1 + c] - data[q0 + c]) > limit / 2) continue
      const s = d * k
      data[p0 + c] += s / 3; data[q0 + c] -= s / 3; data[p1 + c] += s / 6; data[q1 + c] -= s / 6
    }
  }
  for (let y = 0; y < h; y++) for (let x = 8; x < w - 1; x += 8) { const i = (y * w + x) * 4; fix(i - 8, i - 4, i, i + 4) }
  const row = w * 4
  for (let y = 8; y < h - 1; y += 8) for (let x = 0; x < w; x++) { const i = (y * w + x) * 4; fix(i - 2 * row, i - row, i, i + row) }
}

/** Edge-preserving smoothing: a self-guided filter. */
function selfGuided(a: Float32Array, w: number, h: number, r: number, eps: number) {
  const m = boxBlur(a, w, h, r)
  const sq = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) sq[i] = a[i] * a[i]
  const m2 = boxBlur(sq, w, h, r)
  const A = new Float32Array(a.length), B = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) { const v = m2[i] - m[i] * m[i]; A[i] = v / (v + eps); B[i] = m[i] * (1 - A[i]) }
  const mA = boxBlur(A, w, h, r), mB = boxBlur(B, w, h, r)
  const out = new Float32Array(a.length)
  for (let i = 0; i < a.length; i++) out[i] = mA[i] * a[i] + mB[i]
  return out
}

/** Returns an enhanced copy; alpha is untouched. `scale` keeps previews comparable to full size. */
export function enhance(img: Rgba, p: EnhanceParams, scale = 1, gains = whiteBalanceGains(img)): Rgba {
  if (isNeutral(p)) return img
  const { w: W, h: H } = img
  const out: Rgba = { data: img.data.slice(), w: W, h: H }
  if (p.dejpeg > 0 && scale === 1) deblock(out, p.dejpeg)
  const wb = p.whiteBalance / 100
  const gR = (1 + (gains[0] - 1) * wb) * (1 + p.warmth * 0.0022 + p.tint * 0.0008)
  const gG = (1 + (gains[1] - 1) * wb) * (1 - p.tint * 0.0018)
  const gB = (1 + (gains[2] - 1) * wb) * (1 - p.warmth * 0.0022 + p.tint * 0.0008)
  const sat = 1 + p.saturation / 100, con = 1 + p.contrast / 125, bri = p.brightness * 0.9
  const needs = p.denoise > 0 || p.detail > 0 || p.sharpen > 0
  const rD = Math.max(1, Math.round(2 * scale)), rL = Math.max(2, Math.round(10 * scale)), sS = Math.max(0.5, 1.1 * scale)
  const pad = rL * 2 + 8, S = 384
  const read = needs ? out.data.slice() : out.data
  for (let ys = 0; ys < H; ys += S) {
    const ye = Math.min(H, ys + S)
    const y0 = Math.max(0, ys - pad), y1 = Math.min(H, ye + pad), h = y1 - y0, n = W * h
    let Y0: Float32Array | null = null, Y1: Float32Array | null = null
    let cb: Float32Array | null = null, cr: Float32Array | null = null
    if (needs) {
      Y0 = new Float32Array(n)
      cb = p.denoise > 0 ? new Float32Array(n) : null
      cr = p.denoise > 0 ? new Float32Array(n) : null
      for (let i = 0, s = y0 * W * 4; i < n; i++, s += 4) {
        const l = 0.299 * read[s] + 0.587 * read[s + 1] + 0.114 * read[s + 2]
        Y0[i] = l
        if (cb && cr) { cb[i] = read[s + 2] - l; cr[i] = read[s] - l }
      }
      let base = Y0
      if (p.denoise > 0) {
        base = selfGuided(Y0, W, h, rD, (p.denoise * 0.16) ** 2)
        cb = selfGuided(cb!, W, h, rD * 2, (p.denoise * 0.35) ** 2)
        cr = selfGuided(cr!, W, h, rD * 2, (p.denoise * 0.35) ** 2)
      }
      Y1 = base === Y0 ? Y0.slice() : base.slice()
      if (p.detail > 0) {
        const low = selfGuided(base, W, h, rL, 400), k = p.detail / 70
        for (let i = 0; i < n; i++) Y1[i] += (base[i] - low[i]) * k
      }
      if (p.sharpen > 0) {
        const soft = gaussian(base, W, h, sS), k = p.sharpen / 55
        for (let i = 0; i < n; i++) { const d = base[i] - soft[i]; if (Math.abs(d) > 0.8) Y1[i] += clamp(d * k, -28, 28) }
      }
    }
    for (let y = ys; y < ye; y++) {
      for (let x = 0; x < W; x++) {
        const s = (y * W + x) * 4, i = (y - y0) * W + x
        let r = read[s], g = read[s + 1], b = read[s + 2]
        if (Y0 && Y1) {
          if (cb && cr) {
            r = Y1[i] + cr[i]; b = Y1[i] + cb[i]; g = (Y1[i] - 0.299 * r - 0.114 * b) / 0.587
          } else { const d = Y1[i] - Y0[i]; r += d; g += d; b += d }
        }
        r = (r * gR - 128) * con + 128 + bri; g = (g * gG - 128) * con + 128 + bri; b = (b * gB - 128) * con + 128 + bri
        const l = 0.299 * r + 0.587 * g + 0.114 * b
        out.data[s] = l + (r - l) * sat; out.data[s + 1] = l + (g - l) * sat; out.data[s + 2] = l + (b - l) * sat
      }
    }
  }
  return out
}
