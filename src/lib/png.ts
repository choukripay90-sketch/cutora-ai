import type { Rgba } from './types'

interface Info { complete: boolean; w: number; h: number; plain: boolean; idat: Uint8Array[] }
/** Walks the chunks. `plain` means 8-bit RGBA, not interlaced, with no colour profile to convert. */
export function inspectPng(b: Uint8Array): Info {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out: Info = { complete: false, w: 0, h: 0, plain: false, idat: [] }
  for (let p = 8; p + 12 <= b.length;) {
    const n = v.getUint32(p), t = String.fromCharCode(b[p + 4], b[p + 5], b[p + 6], b[p + 7])
    if (p + 12 + n > b.length) return out
    if (t === 'IHDR') { out.w = v.getUint32(p + 8); out.h = v.getUint32(p + 12); out.plain = b[p + 16] === 8 && b[p + 17] === 6 && b[p + 20] === 0 }
    else if (t === 'IDAT') out.idat.push(b.subarray(p + 8, p + 8 + n))
    else if (t === 'iCCP' || t === 'cICP' || t === 'acTL' || (t === 'gAMA' && v.getUint32(p + 8) !== 45455)) out.plain = false
    else if (t === 'IEND') { out.complete = true; return out }
    p += n + 12
  }
  return out
}

/**
 * Exact reader for PNGs that carry transparency. A canvas stores premultiplied colour, so reading
 * semi-transparent pixels through it changes their RGB values; this path does not.
 */
export async function readPlainPng(info: Info): Promise<Rgba> {
  const { w, h } = info, row = w * 4, data = new Uint8ClampedArray(row * h), px = new Uint8Array(data.buffer)
  const rd = new Blob(info.idat as BlobPart[]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  let y = 0, x = -1, f = 0
  for (;;) {
    const { done, value } = await rd.read()
    if (done) break
    for (let i = 0; i < value.length && y < h;) {
      if (x < 0) { f = value[i++]; x = 0; continue }
      const n = Math.min(value.length - i, row - x), o = y * row
      px.set(value.subarray(i, i + n), o + x); i += n; x += n
      if (x < row) continue
      if (f === 1) for (let k = 4; k < row; k++) px[o + k] += px[o + k - 4]
      else if (f === 2) { if (y) for (let k = 0; k < row; k++) px[o + k] += px[o + k - row] }
      else if (f === 3) for (let k = 0; k < row; k++) px[o + k] += ((k > 3 ? px[o + k - 4] : 0) + (y ? px[o + k - row] : 0)) >> 1
      else if (f === 4) for (let k = 0; k < row; k++) {
        const a = k > 3 ? px[o + k - 4] : 0, u = y ? px[o + k - row] : 0, c = k > 3 && y ? px[o + k - row - 4] : 0
        const e = a + u - c, pa = Math.abs(e - a), pb = Math.abs(e - u), pc = Math.abs(e - c)
        px[o + k] += pa <= pb && pa <= pc ? a : pb <= pc ? u : c
      } else if (f) throw new Error('Invalid PNG filter')
      y++; x = -1
    }
  }
  if (y < h) throw new Error('PNG data ended early')
  return { data, w, h }
}
