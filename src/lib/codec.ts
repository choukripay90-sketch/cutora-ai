import { Zlib } from 'fflate'

/* ------------------------------------------------ identification by content */

export type FileKind = 'png' | 'jpeg' | 'webp' | 'heic' | 'avif' | 'bmp' | 'tiff' | 'gif' | 'unknown'

/** Identifies a file by its leading bytes; names and MIME types are not trusted. */
export function sniff(b: Uint8Array): FileKind {
  const s = (o: number, n: number) => String.fromCharCode(...b.subarray(o, o + n))
  if (b.length < 12) return 'unknown'
  if (b[0] === 0x89 && s(1, 3) === 'PNG') return 'png'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (s(0, 4) === 'RIFF' && s(8, 4) === 'WEBP') return 'webp'
  if (s(0, 3) === 'GIF') return 'gif'
  if (s(0, 2) === 'BM') return 'bmp'
  if ((s(0, 2) === 'II' && b[2] === 42) || (s(0, 2) === 'MM' && b[3] === 42)) return 'tiff'
  if (s(4, 4) === 'ftyp') {
    const size = Math.min(b.length, new DataView(b.buffer, b.byteOffset).getUint32(0), 64)
    const brands = s(8, Math.max(4, size - 8))
    if (/avi[fs]/.test(brands)) return 'avif'
    if (/hei[cxms]|hev[cx]|mif1|msf1/.test(brands)) return 'heic'
  }
  return 'unknown'
}

/** Pixel size from the header alone, so huge images are refused before decoding. */
export function headerSize(b: Uint8Array, kind: FileKind): { w: number; h: number } | null {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength)
  try {
    if (kind === 'png') return { w: v.getUint32(16), h: v.getUint32(20) }
    if (kind === 'bmp') return { w: Math.abs(v.getInt32(18, true)), h: Math.abs(v.getInt32(22, true)) }
    if (kind === 'gif') return { w: v.getUint16(6, true), h: v.getUint16(8, true) }
    if (kind === 'webp') {
      const t = String.fromCharCode(b[12], b[13], b[14], b[15])
      if (t === 'VP8X') return { w: 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), h: 1 + (b[27] | (b[28] << 8) | (b[29] << 16)) }
      if (t === 'VP8L') { const n = v.getUint32(21, true); return { w: (n & 0x3fff) + 1, h: ((n >> 14) & 0x3fff) + 1 } }
      if (t === 'VP8 ') return { w: v.getUint16(26, true) & 0x3fff, h: v.getUint16(28, true) & 0x3fff }
    }
    if (kind === 'jpeg') {
      let p = 2
      while (p + 9 < b.length) {
        if (b[p] !== 0xff) { p++; continue }
        const m = b[p + 1]
        if (m === 0xff) { p++; continue }
        if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: v.getUint16(p + 5), w: v.getUint16(p + 7) }
        p += 2 + v.getUint16(p + 2)
      }
    }
  } catch { /* truncated header */ }
  return null
}

/* ------------------------------------------------ EXIF (opt-in retention) */

/** Raw TIFF block of a JPEG's EXIF segment with orientation reset, or null. */
export function readExif(b: Uint8Array): Uint8Array | null {
  let p = 2
  while (p + 4 < b.length && b[p] === 0xff) {
    const m = b[p + 1], len = (b[p + 2] << 8) | b[p + 3]
    if (m === 0xe1 && b[p + 4] === 0x45 && b[p + 5] === 0x78 && b[p + 6] === 0x69 && b[p + 7] === 0x66) {
      const t = b.slice(p + 10, p + 2 + len), v = new DataView(t.buffer), le = t[0] === 0x49
      try {
        const ifd = v.getUint32(4, le), n = v.getUint16(ifd, le)
        for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; if (v.getUint16(e, le) === 0x0112) v.setUint16(e + 8, 1, le) }
      } catch { return null }
      return t
    }
    if (m === 0xda) break
    p += 2 + len
  }
  return null
}

/* ------------------------------------------------ PNG encoder */

const CRC = new Uint32Array(256)
for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0 }

function chunk(type: string, body: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(body.length + 12), v = new DataView(out.buffer)
  v.setUint32(0, body.length)
  for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i)
  out.set(body, 8)
  let c = 0xffffffff
  for (let i = 4; i < out.length - 4; i++) c = CRC[(c ^ out[i]) & 255] ^ (c >>> 8)
  v.setUint32(out.length - 4, (c ^ 0xffffffff) >>> 0)
  return out
}

export interface PngOptions { dpi?: number; exif?: Uint8Array | null; fast?: boolean; onRow?: (y: number) => void }

/**
 * Streaming lossless 8-bit PNG encoder. Writing the file ourselves (rather than
 * through a canvas) keeps exact RGB values next to partial alpha and is not
 * subject to iOS canvas-area limits. Opaque images are stored without alpha
 * only when `alpha` is false.
 */
export async function encodePng(rows: Iterable<Uint8ClampedArray>, w: number, h: number, alpha: boolean, o: PngOptions = {}): Promise<Blob> {
  const parts: BlobPart[] = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10])]
  const head = new Uint8Array(13), hv = new DataView(head.buffer)
  hv.setUint32(0, w); hv.setUint32(4, h); head[8] = 8; head[9] = alpha ? 6 : 2
  parts.push(chunk('IHDR', head), chunk('sRGB', new Uint8Array([0])))
  if (o.dpi) {
    const b = new Uint8Array(9), v = new DataView(b.buffer), ppm = Math.round(o.dpi / 0.0254)
    v.setUint32(0, ppm); v.setUint32(4, ppm); b[8] = 1
    parts.push(chunk('pHYs', b))
  }
  if (o.exif) parts.push(chunk('eXIf', o.exif))

  const bpp = alpha ? 4 : 3, stride = w * bpp
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride)
  const cand = o.fast ? [2] : [0, 1, 2, 3, 4]
  const lines = cand.map(() => new Uint8Array(stride + 1))
  const filterRow = (row: Uint8ClampedArray) => {
    if (alpha) cur.set(row)
    else for (let i = 0, j = 0; i < row.length; i += 4) { cur[j++] = row[i]; cur[j++] = row[i + 1]; cur[j++] = row[i + 2] }
    let best = 0, bestSum = Infinity
    for (let k = 0; k < cand.length; k++) {
      const f = cand[k], l = lines[k]
      l[0] = f
      let sum = 0
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i]
        let v = cur[i]
        if (f === 1) v -= a
        else if (f === 2) v -= b
        else if (f === 3) v -= (a + b) >> 1
        else if (f === 4) {
          const c = i >= bpp ? prev[i - bpp] : 0, p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c)
          v -= pa <= pb && pa <= pc ? a : pb <= pc ? b : c
        }
        v &= 255
        l[i + 1] = v
        sum += v < 128 ? v : 256 - v
      }
      if (sum < bestSum) { bestSum = sum; best = k }
    }
    ;[prev, cur] = [cur, prev]
    return lines[best]
  }

  const CHUNK = Math.max(1, Math.floor(262144 / (stride + 1)))
  function* packed() {
    let buf = new Uint8Array(CHUNK * (stride + 1)), n = 0, y = 0
    for (const row of rows) {
      buf.set(filterRow(row), n * (stride + 1))
      o.onRow?.(++y)
      if (++n === CHUNK) { yield buf; buf = new Uint8Array(CHUNK * (stride + 1)); n = 0 }
    }
    if (n) yield buf.subarray(0, n * (stride + 1))
  }

  if (typeof CompressionStream !== 'undefined') {
    const cs = new CompressionStream('deflate')
    const writer = cs.writable.getWriter(), reader = cs.readable.getReader()
    const pump = (async () => { for (;;) { const { done, value } = await reader.read(); if (done) return; parts.push(chunk('IDAT', value)) } })()
    for (const b of packed()) await writer.write(b as Uint8Array<ArrayBuffer>)
    await writer.close()
    await pump
  } else {
    const z = new Zlib({ level: 6 }, (d) => { if (d.length) parts.push(chunk('IDAT', d)) })
    for (const b of packed()) z.push(b)
    z.push(new Uint8Array(0), true)
  }
  parts.push(chunk('IEND', new Uint8Array(0)))
  return new Blob(parts, { type: 'image/png' })
}

/* ------------------------------------------------ JPEG metadata */

/** Sets the JFIF density and optionally inserts an EXIF block. */
export async function patchJpeg(blob: Blob, dpi: number, exif: Uint8Array | null): Promise<Blob> {
  const b = new Uint8Array(await blob.arrayBuffer())
  let rest = 2
  const jfif = b[2] === 0xff && b[3] === 0xe0 && b[6] === 0x4a
  if (jfif) rest = 4 + ((b[4] << 8) | b[5])
  const app0 = new Uint8Array([0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 1, dpi ? 1 : 0, dpi >> 8, dpi & 255, dpi >> 8, dpi & 255, 0, 0])
  if (!dpi) { app0[13] = 1; app0[15] = 1 }
  const parts: BlobPart[] = [b.slice(0, 2), app0]
  if (exif && exif.length < 65000) {
    const len = exif.length + 8, h = new Uint8Array(len + 2)
    h.set([0xff, 0xe1, len >> 8, len & 255, 0x45, 0x78, 0x69, 0x66, 0, 0]); h.set(exif, 10)
    parts.push(h)
  }
  parts.push(b.slice(rest))
  return new Blob(parts, { type: 'image/jpeg' })
}

/** Removes path and control characters; keeps readable names. */
export const safeName = (s: string) =>
  s.replace(/\.[a-z0-9]{2,5}$/i, '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '-').replace(/^\.+/, '').trim().slice(0, 100) || 'cutora-image'
