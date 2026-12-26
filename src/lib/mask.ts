import { distanceTo, boxBlur, clamp, gaussian, morph, resizeBilinear } from './filters'
import type { MaskParams, Rect, Rgba } from './types'

/* ------------------------------------------------ non-destructive adjustments */

export const maskPadding = (p: MaskParams) =>
  Math.ceil(Math.abs(p.expand) + p.smooth * 3 + p.feather * 3) + 2

const spatial = (p: MaskParams) => p.expand !== 0 || p.smooth > 0 || p.feather > 0

/** Applies the mask adjustments to one rectangle; reads enough surrounding mask to be seam-free. */
export function effectiveRect(mask: Uint8Array, W: number, H: number, p: MaskParams, r: Rect): Uint8Array {
  const out = new Uint8Array(r.w * r.h)
  const lo = Math.max(0, p.strength) * 0.006
  const hi = 1 - Math.max(0, -p.strength) * 0.006
  const lut = new Float32Array(256)
  for (let i = 0; i < 256; i++) lut[i] = clamp((i / 255 - lo) / (hi - lo), 0, 1)
  if (!spatial(p)) {
    for (let y = 0; y < r.h; y++) {
      const s = (r.y + y) * W + r.x
      for (let x = 0; x < r.w; x++) out[y * r.w + x] = Math.round(lut[mask[s + x]] * 255)
    }
    return out
  }
  const pad = maskPadding(p)
  const x0 = Math.max(0, r.x - pad), y0 = Math.max(0, r.y - pad)
  const x1 = Math.min(W, r.x + r.w + pad), y1 = Math.min(H, r.y + r.h + pad)
  const w = x1 - x0, h = y1 - y0
  let f: Float32Array = new Float32Array(w * h)
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) f[y * w + x] = lut[mask[(y0 + y) * W + x0 + x]]
  if (p.expand) f = morph(f, w, h, Math.abs(Math.round(p.expand)), p.expand > 0)
  if (p.smooth > 0) {
    f = gaussian(f, w, h, p.smooth)
    const k = 1 + p.smooth * 1.5
    for (let i = 0; i < f.length; i++) f[i] = clamp((f[i] - 0.5) * k + 0.5, 0, 1)
  }
  if (p.feather > 0) f = gaussian(f, w, h, p.feather)
  for (let y = 0; y < r.h; y++)
    for (let x = 0; x < r.w; x++) out[y * r.w + x] = Math.round(f[(r.y - y0 + y) * w + r.x - x0 + x] * 255)
  return out
}

/** Full-size version, processed in strips to bound memory. */
export function effectiveMask(mask: Uint8Array, W: number, H: number, p: MaskParams): Uint8Array {
  if (!spatial(p) && p.strength === 0) return mask
  const out = new Uint8Array(W * H)
  for (let y = 0; y < H; y += 512) {
    const h = Math.min(512, H - y)
    out.set(effectiveRect(mask, W, H, p, { x: 0, y, w: W, h }), y * W)
  }
  return out
}

/* ------------------------------------------------ edge colour decontamination */

/**
 * Optional: removes background colour from semi-transparent boundary pixels.
 * Fully opaque pixels are never touched. Writes into `rgba.data`.
 */
export function decontaminate(rgba: Rgba, alpha: Uint8Array, amount: number, radius = 8) {
  if (amount <= 0) return
  const { data, w: W, h: H } = rgba
  const src = data.slice()
  const pad = radius * 2 + 1
  for (let ys = 0; ys < H; ys += 512) {
    const y0 = Math.max(0, ys - pad), y1 = Math.min(H, ys + 512 + pad), h = y1 - y0
    let any = false
    for (let i = ys * W, e = Math.min(H, ys + 512) * W; i < e; i++) if (alpha[i] > 0 && alpha[i] < 255) { any = true; break }
    if (!any) continue
    const n = W * h
    const fw = new Float32Array(n), bw = new Float32Array(n)
    for (let i = 0, s = y0 * W; i < n; i++, s++) { fw[i] = alpha[s] >= 245 ? 1 : 0; bw[i] = alpha[s] <= 8 ? 1 : 0 }
    const blur = (a: Float32Array) => boxBlur(boxBlur(a, W, h, radius), W, h, radius)
    const fwB = blur(fw), bwB = blur(bw)
    for (let c = 0; c < 3; c++) {
      const f = new Float32Array(n), b = new Float32Array(n)
      for (let i = 0, s = y0 * W; i < n; i++, s++) { const v = src[s * 4 + c]; f[i] = v * fw[i]; b[i] = v * bw[i] }
      const fB = blur(f), bB = blur(b)
      for (let y = ys; y < Math.min(H, ys + 512); y++) {
        for (let x = 0; x < W; x++) {
          const s = y * W + x, a = alpha[s] / 255
          if (a <= 0 || a >= 1) continue
          const i = (y - y0) * W + x
          const hasF = fwB[i] > 1e-4, hasB = bwB[i] > 1e-4
          if (!hasF && !hasB) continue
          const v = src[s * 4 + c]
          const solved = hasB ? clamp((v - (1 - a) * (bB[i] / bwB[i])) / a, 0, 255) : v
          const near = hasF ? fB[i] / fwB[i] : solved
          const est = near + (solved - near) * a
          data[s * 4 + c] = v + (est - v) * (amount / 100)
        }
      }
    }
  }
}

/* ------------------------------------------------ matte refinement at source size */

/** Area-average downsample of RGB to floats in 0..1, one plane per channel. */
export function rgbPlanes(src: Rgba, w: number, h: number): [Float32Array, Float32Array, Float32Array] {
  const planes: [Float32Array, Float32Array, Float32Array] = [new Float32Array(w * h), new Float32Array(w * h), new Float32Array(w * h)]
  const sx = src.w / w, sy = src.h / h
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(src.h, Math.floor((y + 1) * sy)))
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * sx), x1 = Math.max(x0 + 1, Math.min(src.w, Math.floor((x + 1) * sx)))
      let r = 0, g = 0, b = 0
      for (let yy = y0; yy < y1; yy++)
        for (let p = (yy * src.w + x0) * 4, e = (yy * src.w + x1) * 4; p < e; p += 4) { r += src.data[p]; g += src.data[p + 1]; b += src.data[p + 2] }
      const k = 1 / ((y1 - y0) * (x1 - x0) * 255), i = y * w + x
      planes[0][i] = r * k; planes[1][i] = g * k; planes[2][i] = b * k
    }
  }
  return planes
}

export interface RefineOptions { radius: number; eps: number; workSize: number }

/**
 * Turns a reduced-resolution probability map into a source-resolution alpha matte.
 * A colour guided filter fits a local linear model between the photo and the
 * mask; its coefficients are evaluated against the full-resolution pixels, so
 * uncertain boundaries follow real image edges rather than an enlarged mask.
 * Confident regions stay fully opaque or fully transparent.
 */
/** Fades weak detections that lie far from anything the model is sure about, such as a pale shape behind the subject. */
export function dropGhosts(prob: Float32Array, w: number, h: number): Float32Array {
  const sure = new Uint8Array(w * h)
  let any = false
  for (let i = 0; i < sure.length; i++) if (prob[i] > 0.75) { sure[i] = 1; any = true }
  if (!any) return prob
  const d = distanceTo(sure, w, h), a = Math.max(w, h) * 0.02, b = Math.max(w, h) * 0.06
  return prob.map((p, i) => (d[i] <= a ? p : p * clamp((b - d[i]) / (b - a), 0, 1)))
}

export function refineMask(prob: Float32Array, pw: number, ph: number, src: Rgba, opt: RefineOptions): Uint8Array {
  const { w: W, h: H } = src
  const k = Math.min(1, opt.workSize / Math.max(W, H))
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k)), n = w * h
  const [R, G, B] = rgbPlanes(src, w, h)
  const p = resizeBilinear(dropGhosts(prob, pw, ph), pw, ph, w, h)
  const r = opt.radius
  const mean = (a: Float32Array) => boxBlur(a, w, h, r)
  const prod = (a: Float32Array, b: Float32Array) => { const o = new Float32Array(n); for (let i = 0; i < n; i++) o[i] = a[i] * b[i]; return mean(o) }
  const mR = mean(R), mG = mean(G), mB = mean(B), mP = mean(p)
  const RR = prod(R, R), RG = prod(R, G), RB = prod(R, B), GG = prod(G, G), GB = prod(G, B), BB = prod(B, B)
  const RP = prod(R, p), GP = prod(G, p), BP = prod(B, p)
  const aR = new Float32Array(n), aG = new Float32Array(n), aB = new Float32Array(n), b0 = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const r_ = mR[i], g_ = mG[i], b_ = mB[i], m = mP[i]
    const s11 = RR[i] - r_ * r_ + opt.eps, s12 = RG[i] - r_ * g_, s13 = RB[i] - r_ * b_
    const s22 = GG[i] - g_ * g_ + opt.eps, s23 = GB[i] - g_ * b_, s33 = BB[i] - b_ * b_ + opt.eps
    const c1 = RP[i] - r_ * m, c2 = GP[i] - g_ * m, c3 = BP[i] - b_ * m
    const i11 = s22 * s33 - s23 * s23, i12 = s13 * s23 - s12 * s33, i13 = s12 * s23 - s13 * s22
    const i22 = s11 * s33 - s13 * s13, i23 = s12 * s13 - s11 * s23, i33 = s11 * s22 - s12 * s12
    const det = s11 * i11 + s12 * i12 + s13 * i13 || 1e-12
    aR[i] = (i11 * c1 + i12 * c2 + i13 * c3) / det
    aG[i] = (i12 * c1 + i22 * c2 + i23 * c3) / det
    aB[i] = (i13 * c1 + i23 * c2 + i33 * c3) / det
    b0[i] = m - aR[i] * r_ - aG[i] * g_ - aB[i] * b_
  }
  const A = [mean(aR), mean(aG), mean(aB), mean(b0)]
  const near = Math.max(2, Math.round(r / 2))
  const lowMax = morph(p, w, h, near, true), lowMin = morph(p, w, h, near, false)
  const out = new Uint8Array(W * H)
  for (let y = 0; y < H; y++) {
    const fy = clamp(((y + 0.5) * h) / H - 0.5, 0, h - 1), y0 = fy | 0, y1 = Math.min(y0 + 1, h - 1), ty = fy - y0
    for (let x = 0; x < W; x++) {
      const fx = clamp(((x + 0.5) * w) / W - 0.5, 0, w - 1), x0 = fx | 0, x1 = Math.min(x0 + 1, w - 1), tx = fx - x0
      const i00 = y0 * w + x0, i01 = y0 * w + x1, i10 = y1 * w + x0, i11 = y1 * w + x1
      const o = y * W + x
      if (lowMin[i00] > 0.9 && lowMin[i11] > 0.9) { out[o] = 255; continue }
      if (lowMax[i00] < 0.08 && lowMax[i11] < 0.08) continue
      const w00 = (1 - tx) * (1 - ty), w01 = tx * (1 - ty), w10 = (1 - tx) * ty, w11 = tx * ty
      const s = o * 4
      let q = 0
      for (let c = 0; c < 4; c++) {
        const a = A[c]
        const v = a[i00] * w00 + a[i01] * w01 + a[i10] * w10 + a[i11] * w11
        q += c < 3 ? (v * src.data[s + c]) / 255 : v
      }
      const v = clamp((q - 0.1) / 0.8, 0, 1)
      out[o] = Math.round((v * 0.5 + v * v * (3 - 2 * v) * 0.5) * 255) // mild S-curve suppresses faint residue
    }
  }
  return out
}

/* ------------------------------------------------ artwork: border-connected background */

export interface ArtworkResult { mask: Uint8Array; background: [number, number, number]; coverage: number; enclosedAreas: number; removedShare: number }

/**
 * For logos and illustrations on a flat backdrop. Only pixels *connected to the
 * image border* through the backdrop colour are removed, so same-coloured text
 * and highlights inside the design survive. Returns null when the border is not
 * a flat colour, in which case the neural model must be used.
 */
export function artworkMask(src: Rgba, opts: { tolerance?: number; clearEnclosed?: boolean } = {}): ArtworkResult | null {
  const { data, w: W, h: H } = src
  const tol = opts.tolerance ?? 30, tol2 = tol * tol, N = W * H
  const bins = new Map<number, [number, number, number, number]>()
  const border: number[] = []
  const stepX = Math.max(1, Math.floor(W / 1000)), stepY = Math.max(1, Math.floor(H / 1000))
  for (let x = 0; x < W; x += stepX) border.push(x, (H - 1) * W + x)
  for (let y = 0; y < H; y += stepY) border.push(y * W, y * W + W - 1)
  for (const i of border) {
    const p = i * 4, key = ((data[p] >> 4) << 8) | ((data[p + 1] >> 4) << 4) | (data[p + 2] >> 4)
    const b = bins.get(key) ?? [0, 0, 0, 0]
    b[0] += data[p]; b[1] += data[p + 1]; b[2] += data[p + 2]; b[3]++
    bins.set(key, b)
  }
  const top = [...bins.values()].sort((a, b) => b[3] - a[3])[0]
  const bg: [number, number, number] = [top[0] / top[3], top[1] / top[3], top[2] / top[3]]
  const d2 = (i: number) => { const p = i * 4, a = data[p] - bg[0], b = data[p + 1] - bg[1], c = data[p + 2] - bg[2]; return a * a + b * b + c * c }
  let hit = 0
  for (const i of border) if (d2(i) < tol2) hit++
  const coverage = hit / border.length
  if (coverage < 0.75) return null

  const state = new Uint8Array(N) // 1 = backdrop, 2 = enclosed area that looks like the backdrop
  let stack = new Int32Array(1 << 16), sp = 0
  const push = (i: number) => {
    if (sp === stack.length) { const s = new Int32Array(stack.length * 2); s.set(stack); stack = s }
    stack[sp++] = i
  }
  const flood = (seed: number, mark: number) => {
    let count = 0
    push(seed)
    while (sp) {
      const i = stack[--sp]
      if (state[i] || d2(i) >= tol2) continue
      const y0 = Math.floor(i / W) * W
      let l = i, r = i
      while (l > y0 && !state[l - 1] && d2(l - 1) < tol2) l--
      while (r < y0 + W - 1 && !state[r + 1] && d2(r + 1) < tol2) r++
      for (let k = l; k <= r; k++) state[k] = mark
      count += r - l + 1
      for (const off of [-W, W]) {
        let open = false
        for (let k = l + off; k <= r + off; k++) {
          if (k < 0 || k >= N) break
          const ok = !state[k] && d2(k) < tol2
          if (ok && !open) push(k)
          open = ok
        }
      }
    }
    return count
  }
  for (let x = 0; x < W; x++) { flood(x, 1); flood((H - 1) * W + x, 1) }
  for (let y = 0; y < H; y++) { flood(y * W, 1); flood(y * W + W - 1, 1) }
  let enclosed = 0
  const minArea = Math.max(12, N * 2e-6)
  for (let i = 0; i < N; i++) if (!state[i] && d2(i) < tol2 && flood(i, 2) >= minArea) enclosed++

  const isBg = (i: number) => state[i] === 1 || (opts.clearEnclosed === true && state[i] === 2)
  const mask = new Uint8Array(N)
  let removed = 0
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x, self = isBg(i)
      if (self) removed++
      let edge = false
      for (let dy = -1; dy <= 1 && !edge; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy
          if (xx >= 0 && yy >= 0 && xx < W && yy < H && isBg(yy * W + xx) !== self) { edge = true; break }
        }
      if (!edge) { mask[i] = self ? 0 : 255; continue }
      // Anti-aliased edge: position of this colour between backdrop and the nearby ink.
      let best = 0, bi = i
      for (let yy = Math.max(0, y - 2); yy <= Math.min(H - 1, y + 2); yy++)
        for (let xx = Math.max(0, x - 2); xx <= Math.min(W - 1, x + 2); xx++) {
          const j = yy * W + xx
          if (isBg(j)) continue
          const d = d2(j)
          if (d > best) { best = d; bi = j }
        }
      if (best < tol2) { mask[i] = self ? 0 : 255; continue }
      const p = i * 4, q = bi * 4
      let dot = 0
      for (let c = 0; c < 3; c++) dot += (data[p + c] - bg[c]) * (data[q + c] - bg[c])
      const a = clamp(dot / best, 0, 1)
      mask[i] = a > 0.96 ? 255 : a < 0.06 ? 0 : Math.round(a * 255)
    }
  }
  return { mask, background: bg, coverage, enclosedAreas: enclosed, removedShare: removed / N }
}

/* ------------------------------------------------ separate subjects */

export interface Component { id: number; area: number; box: Rect }
export interface Labels { labels: Uint16Array; w: number; h: number; items: Component[] }

/** Connected foreground regions, found on a reduced copy of the mask. */
export function findSubjects(mask: Uint8Array, W: number, H: number, maxSide = 768, minShare = 0.002): Labels {
  const k = Math.min(1, maxSide / Math.max(W, H))
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k))
  const on = new Uint8Array(w * h)
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) on[y * w + x] = mask[Math.min(H - 1, Math.floor((y + 0.5) / k)) * W + Math.min(W - 1, Math.floor((x + 0.5) / k))] > 127 ? 1 : 0
  const labels = new Uint16Array(w * h)
  const items: Component[] = []
  const stack: number[] = []
  let next = 1
  for (let i = 0; i < on.length; i++) {
    if (!on[i] || labels[i] || next > 65000) continue
    const id = next++
    let area = 0, x0 = w, y0 = h, x1 = 0, y1 = 0
    labels[i] = id; stack.push(i)
    while (stack.length) {
      const p = stack.pop()!, x = p % w, y = (p - x) / w
      area++
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy
          if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue
          const q = yy * w + xx
          if (on[q] && !labels[q]) { labels[q] = id; stack.push(q) }
        }
    }
    if (area >= w * h * minShare) items.push({ id, area: area / (w * h), box: { x: x0 / k, y: y0 / k, w: (x1 - x0 + 1) / k, h: (y1 - y0 + 1) / k } })
  }
  // Grow labels a little so each subject owns its soft edge.
  for (let pass = 0; pass < 4; pass++) {
    const prev = labels.slice()
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const p = y * w + x
        if (prev[p]) continue
        labels[p] = (x > 0 && prev[p - 1]) || (x < w - 1 && prev[p + 1]) || (y > 0 && prev[p - w]) || (y < h - 1 && prev[p + w]) || 0
      }
  }
  items.sort((a, b) => b.area - a.area)
  return { labels, w, h, items }
}

export const labelAt = (l: Labels, x: number, y: number, W: number, H: number) =>
  l.labels[Math.min(l.h - 1, Math.floor((y * l.h) / H)) * l.w + Math.min(l.w - 1, Math.floor((x * l.w) / W))]

/** Bounding box of visible mask pixels, or null if everything is transparent. */
export function maskBounds(mask: Uint8Array, W: number, H: number, threshold = 8): Rect | null {
  let x0 = W, y0 = H, x1 = -1, y1 = -1
  for (let y = 0; y < H; y++) {
    const o = y * W
    for (let x = 0; x < W; x++) if (mask[o + x] > threshold) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; y1 = y }
  }
  return x1 < 0 ? null : { x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 }
}
