/** Small single-channel float filters shared by the mask and enhancement code. */
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v)

/** Separable box blur with edge-correct normalisation. Returns a new array. */
export function boxBlur(src: Float32Array, w: number, h: number, r: number): Float32Array {
  r = Math.round(r)
  if (r < 1) return src.slice()
  const tmp = new Float32Array(src.length)
  const out = new Float32Array(src.length)
  for (let y = 0; y < h; y++) {
    const o = y * w
    let sum = 0
    const first = Math.min(r, w - 1)
    for (let x = 0; x <= first; x++) sum += src[o + x]
    for (let x = 0; x < w; x++) {
      const lo = x - r, hi = x + r
      tmp[o + x] = sum / (Math.min(hi, w - 1) - Math.max(lo, 0) + 1)
      if (hi + 1 < w) sum += src[o + hi + 1]
      if (lo >= 0) sum -= src[o + lo]
    }
  }
  const acc = new Float64Array(w)
  for (let y = 0; y <= Math.min(r, h - 1); y++) for (let x = 0; x < w; x++) acc[x] += tmp[y * w + x]
  for (let y = 0; y < h; y++) {
    const lo = y - r, hi = y + r
    const n = Math.min(hi, h - 1) - Math.max(lo, 0) + 1
    const o = y * w
    for (let x = 0; x < w; x++) out[o + x] = acc[x] / n
    if (hi + 1 < h) { const a = (hi + 1) * w; for (let x = 0; x < w; x++) acc[x] += tmp[a + x] }
    if (lo >= 0) { const a = lo * w; for (let x = 0; x < w; x++) acc[x] -= tmp[a + x] }
  }
  return out
}

/** Three box passes approximate a Gaussian of the given sigma. */
export function gaussian(src: Float32Array, w: number, h: number, sigma: number): Float32Array {
  if (sigma <= 0) return src.slice()
  const r = Math.max(1, Math.round((Math.sqrt(4 * sigma * sigma + 1) - 1) / 2))
  return boxBlur(boxBlur(boxBlur(src, w, h, r), w, h, r), w, h, r)
}

/** One-pixel dilation (or erosion) repeated n times, alternating shapes so corners stay round. */
export function morph(src: Float32Array, w: number, h: number, n: number, grow: boolean): Float32Array {
  let a = src.slice()
  let b = new Float32Array(src.length)
  for (let i = 0; i < n; i++) {
    const square = i % 2 === 1
    for (let y = 0; y < h; y++) {
      const up = y > 0 ? -w : 0, dn = y < h - 1 ? w : 0
      for (let x = 0; x < w; x++) {
        const p = y * w + x
        const l = x > 0 ? -1 : 0, r = x < w - 1 ? 1 : 0
        let v = a[p]
        const t1 = a[p + l], t2 = a[p + r], t3 = a[p + up], t4 = a[p + dn]
        if (grow) {
          if (t1 > v) v = t1; if (t2 > v) v = t2; if (t3 > v) v = t3; if (t4 > v) v = t4
          if (square) v = Math.max(v, a[p + up + l], a[p + up + r], a[p + dn + l], a[p + dn + r])
        } else {
          if (t1 < v) v = t1; if (t2 < v) v = t2; if (t3 < v) v = t3; if (t4 < v) v = t4
          if (square) v = Math.min(v, a[p + up + l], a[p + up + r], a[p + dn + l], a[p + dn + r])
        }
        b[p] = v
      }
    }
    ;[a, b] = [b, a]
  }
  return a
}

export function resizeBilinear(src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array {
  if (sw === dw && sh === dh) return src.slice()
  const out = new Float32Array(dw * dh)
  for (let y = 0; y < dh; y++) {
    const fy = clamp(((y + 0.5) * sh) / dh - 0.5, 0, sh - 1)
    const y0 = fy | 0, y1 = Math.min(y0 + 1, sh - 1), ty = fy - y0
    for (let x = 0; x < dw; x++) {
      const fx = clamp(((x + 0.5) * sw) / dw - 0.5, 0, sw - 1)
      const x0 = fx | 0, x1 = Math.min(x0 + 1, sw - 1), tx = fx - x0
      const a = src[y0 * sw + x0] * (1 - tx) + src[y0 * sw + x1] * tx
      const b = src[y1 * sw + x0] * (1 - tx) + src[y1 * sw + x1] * tx
      out[y * dw + x] = a * (1 - ty) + b * ty
    }
  }
  return out
}

/** Exact Euclidean distance (in pixels) to the nearest pixel where inside() is true. */
export function distanceTo(inside: Uint8Array, w: number, h: number): Float32Array {
  const INF = 1e12
  const g = new Float64Array(w * h)
  for (let i = 0; i < g.length; i++) g[i] = inside[i] ? 0 : INF
  const n = Math.max(w, h)
  const f = new Float64Array(n), d = new Float64Array(n), z = new Float64Array(n + 1), v = new Int32Array(n)
  const pass = (len: number) => {
    let k = 0
    v[0] = 0; z[0] = -INF; z[1] = INF
    for (let q = 1; q < len; q++) {
      let s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k])
      while (k > 0 && s <= z[k]) { k--; s = (f[q] + q * q - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]) }
      k++; v[k] = q; z[k] = s; z[k + 1] = INF
    }
    k = 0
    for (let q = 0; q < len; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]] }
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = g[y * w + x]
    pass(h)
    for (let y = 0; y < h; y++) g[y * w + x] = d[y]
  }
  const out = new Float32Array(w * h)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = g[y * w + x]
    pass(w)
    for (let x = 0; x < w; x++) out[y * w + x] = Math.sqrt(d[x])
  }
  return out
}
