/// <reference lib="webworker" />
import { encodePng, patchJpeg } from '../lib/codec'
import { enhance, whiteBalanceGains } from '../lib/enhance'
import { artworkMask, decontaminate, effectiveMask, refineMask, type RefineOptions } from '../lib/mask'
import { applyMask, composeRows, orient, placeFor, resample } from '../lib/render'
import type { DocState, ExportResult, ExportSettings, MaskParams, Rgba } from '../lib/types'

export type PixelJob =
  | { op: 'refine'; prob: Float32Array; pw: number; ph: number; src: Rgba; opt: RefineOptions }
  | { op: 'artwork'; src: Rgba; clearEnclosed: boolean; tolerance: number }
  | { op: 'shrink'; src: Rgba; w: number; h: number }
  | { op: 'gains'; src: Rgba }
  | { op: 'preview'; mask: Uint8Array | null; W: number; H: number; small: Rgba; state: DocState; gains: [number, number, number]; photo: Rgba | null; compose: { w: number; h: number } | null }
  | { op: 'export'; src: Rgba; mask: Uint8Array | null; state: DocState; photo: Rgba | null; out: ExportSettings }
export interface PreviewResult { cut: Rgba; full: Rgba; composed: Rgba | null }

/** Nearest-centre sampling of the full mask at preview size. */
function maskAt(mask: Uint8Array, W: number, H: number, w: number, h: number) {
  if (w === W && h === H) return mask
  const out = new Uint8Array(w * h), kx = W / w, ky = H / h
  for (let y = 0; y < h; y++) {
    const y0 = Math.floor(y * ky), y1 = Math.min(H - 1, Math.floor((y + 0.75) * ky))
    for (let x = 0; x < w; x++) {
      const x0 = Math.floor(x * kx), x1 = Math.min(W - 1, Math.floor((x + 0.75) * kx))
      out[y * w + x] = (mask[y0 * W + x0] + mask[y0 * W + x1] + mask[y1 * W + x0] + mask[y1 * W + x1] + 2) >> 2
    }
  }
  return out
}
const scaled = (p: MaskParams): boolean => p.decontaminate > 0

async function canvasEncode(rows: Iterable<Uint8ClampedArray>, w: number, h: number, type: string, quality: number): Promise<Blob> {
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d')
  if (!g) throw new Error('canvas-limit')
  const S = 256
  let buf = new Uint8ClampedArray(w * S * 4), n = 0, y = 0
  const flush = () => { if (n) g.putImageData(new ImageData(buf.subarray(0, w * n * 4) as Uint8ClampedArray<ArrayBuffer>, w, n), 0, y - n) }
  for (const r of rows) { buf.set(r, n * w * 4); n++; y++; if (n === S) { flush(); n = 0; buf = new Uint8ClampedArray(w * S * 4) } }
  flush()
  const blob = await c.convertToBlob({ type, quality: quality / 100 })
  if (blob.type !== type) throw new Error('format-unsupported')
  c.width = c.height = 1
  return blob
}

/** Decodes the finished file and checks its size and alpha before it is offered to the user. */
async function validate(blob: Blob, w: number, h: number, wantAlpha: boolean): Promise<'decoded' | 'header'> {
  let b: ImageBitmap
  try { b = await createImageBitmap(blob) } catch {
    if (blob.type === 'image/png') {
      const v = new DataView(await blob.slice(0, 33).arrayBuffer())
      if (v.getUint32(16) === w && v.getUint32(20) === h) return 'header'
    }
    throw new Error('validation-decode')
  }
  try {
    if (b.width !== w || b.height !== h) throw new Error('validation-size')
    const s = Math.min(1, 512 / Math.max(w, h)), c = new OffscreenCanvas(Math.max(1, Math.round(w * s)), Math.max(1, Math.round(h * s)))
    const g = c.getContext('2d')!
    g.drawImage(b, 0, 0, c.width, c.height)
    if (wantAlpha) {
      const d = g.getImageData(0, 0, c.width, c.height).data
      let clear = false
      for (let i = 3; i < d.length; i += 4) if (d[i] < 255) { clear = true; break }
      if (!clear) throw new Error('validation-alpha')
    }
    return 'decoded'
  } finally { b.close() }
}

async function run(j: PixelJob, progress: (p: number, stage: string) => void): Promise<unknown> {
  switch (j.op) {
    case 'refine': return refineMask(j.prob, j.pw, j.ph, j.src, j.opt)
    case 'artwork': return artworkMask(j.src, { clearEnclosed: j.clearEnclosed, tolerance: j.tolerance })
    case 'shrink': return resample(j.src, j.w, j.h)
    case 'gains': return whiteBalanceGains(j.src)
    case 'preview': {
      const { small, state, W, H } = j
      const full = enhance(small, state.enhance, small.w / W, j.gains)
      let cut = full
      if (j.mask) {
        const a = maskAt(effectiveMask(j.mask, W, H, state.mask), W, H, small.w, small.h)
        cut = applyMask(full, a)
        if (scaled(state.mask)) decontaminate(cut, a, state.mask.decontaminate, Math.max(2, Math.round((8 * small.w) / W)))
      }
      let composed: Rgba | null = null
      if (j.compose) {
        const k = small.w / W, { w, h } = j.compose
        const c = state.crop
        const crop = { x: Math.round(c.x * k), y: Math.round(c.y * k), w: 0, h: 0 }
        crop.w = Math.max(1, Math.min(small.w - crop.x, Math.round(c.w * k))); crop.h = Math.max(1, Math.min(small.h - crop.y, Math.round(c.h * k)))
        const data = new Uint8ClampedArray(w * h * 4)
        let y = 0
        for (const row of composeRows(orient(cut, { ...state, crop }), state, placeFor(state, w, h), j.photo, null)) data.set(row, y++ * w * 4)
        composed = { data, w, h }
      }
      return { cut, full, composed } satisfies PreviewResult
    }
    case 'export': {
      const { state, out } = j
      progress(-1, 'Applying your edits')
      let img = enhance(j.src, state.enhance)
      if (j.mask) {
        const a = effectiveMask(j.mask, img.w, img.h, state.mask)
        img = applyMask(img, a)
        decontaminate(img, a, state.mask.decontaminate)
      }
      img = orient(img, state)
      const { width: w, height: h } = out
      let minA = 255
      const jpg = out.format === 'jpeg'
      function* rows() {
        let y = 0
        for (const r of composeRows(img, state, placeFor(state, w, h), j.op === 'export' ? j.photo : null, jpg ? out.matte : null)) {
          for (let i = 3; i < r.length; i += 4) if (r[i] < minA) minA = r[i]
          if (++y % 64 === 0) progress(y / h, 'Writing file')
          yield r
        }
      }
      let blob: Blob
      if (out.format === 'png') blob = await encodePng(rows(), w, h, true, { dpi: out.dpi, exif: out.exif, fast: out.fastCompression })
      else {
        blob = await canvasEncode(rows(), w, h, jpg ? 'image/jpeg' : 'image/webp', out.quality)
        if (jpg) blob = await patchJpeg(blob, out.dpi, out.exif)
      }
      const hasTransparency = minA < 255
      progress(-1, 'Checking the file')
      const validated = await validate(blob, w, h, false)
      return { blob, width: w, height: h, hasTransparency, validated } satisfies ExportResult
    }
  }
}

self.onmessage = async (e: MessageEvent<{ id: number; job: PixelJob }>) => {
  const { id, job } = e.data
  const post = (m: object, t: Transferable[] = []) => (self as unknown as Worker).postMessage({ id, ...m }, t)
  try {
    const result = await run(job, (value, stage) => post({ type: 'progress', value, stage }))
    const t = new Set<Transferable>()
    const collect = (v: unknown) => { if (v instanceof Uint8Array || v instanceof Uint8ClampedArray) t.add(v.buffer as ArrayBuffer); else if (v && typeof v === 'object' && !(v instanceof Blob)) Object.values(v).forEach(collect) }
    collect(result)
    post({ type: 'done', result }, [...t])
  } catch (err) { post({ type: 'error', message: String((err as Error)?.message ?? err) }) }
}
