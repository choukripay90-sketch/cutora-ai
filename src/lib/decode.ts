import { headerSize, readExif, sniff, type FileKind } from './codec'
import { LIMITS, bytes, mp } from './device'
import { inspectPng, readPlainPng } from './png'
import { UserError, type Rgba } from './types'

export interface Decoded { rgba: Rgba; kind: FileKind; hasAlpha: boolean; exif: Uint8Array | null }

const NAMES: Record<FileKind, string> = { png: 'PNG', jpeg: 'JPG', webp: 'WebP', heic: 'HEIC', avif: 'AVIF', bmp: 'BMP', tiff: 'TIFF', gif: 'GIF', unknown: 'unknown' }
export const kindName = (k: FileKind) => NAMES[k]
export const ACCEPT = 'image/png,image/jpeg,image/webp,image/heic,image/heif,image/avif,image/bmp,image/tiff,.heic,.heif,.tif,.tiff,.bmp,.avif'

function checkSize(w: number, h: number) {
  if (!w || !h) throw new UserError('This image has no readable dimensions.', 'The file may be damaged. Try opening and re-saving it.')
  if (w * h > LIMITS.sourcePixels || Math.max(w, h) > LIMITS.side)
    throw new UserError(`This image is ${w} × ${h} px (${mp(w, h)}), more than this device can process safely.`, `The limit here is ${LIMITS.sourcePixels / 1e6} MP. Use a computer for larger files, or import a smaller copy.`)
}

/** Reads pixels tile by tile so photos larger than the canvas limit still work on iOS. */
export function bitmapToRgba(bmp: ImageBitmap | HTMLImageElement, w: number, h: number): Rgba {
  const T = 2048
  const out = new Uint8ClampedArray(w * h * 4)
  const c = document.createElement('canvas')
  for (let y = 0; y < h; y += T)
    for (let x = 0; x < w; x += T) {
      const tw = Math.min(T, w - x), th = Math.min(T, h - y)
      c.width = tw; c.height = th
      const g = c.getContext('2d', { willReadFrequently: true })
      if (!g) throw new UserError('The browser ran out of drawing memory.', 'Close other tabs and try again.')
      g.drawImage(bmp, -x, -y)
      const d = g.getImageData(0, 0, tw, th).data
      for (let r = 0; r < th; r++) out.set(d.subarray(r * tw * 4, (r + 1) * tw * 4), ((y + r) * w + x) * 4)
    }
  c.width = c.height = 0
  return { data: out, w, h }
}

async function native(blob: Blob): Promise<Rgba> {
  // EXIF orientation and embedded colour profiles are applied by the browser decoder (to sRGB).
  try {
    const b = await createImageBitmap(blob, { imageOrientation: 'from-image' })
    try { checkSize(b.width, b.height); return bitmapToRgba(b, b.width, b.height) } finally { b.close() }
  } catch (e) {
    if (e instanceof UserError) throw e
    const url = URL.createObjectURL(blob)
    try {
      const img = new Image()
      img.src = url
      await img.decode()
      checkSize(img.naturalWidth, img.naturalHeight)
      return bitmapToRgba(img, img.naturalWidth, img.naturalHeight)
    } finally { URL.revokeObjectURL(url) }
  }
}

export async function decodeImage(file: Blob): Promise<Decoded> {
  if (file.size === 0) throw new UserError('This file is empty.', 'Choose another image.')
  if (file.size > LIMITS.fileBytes) throw new UserError(`This file is ${bytes(file.size)}; the limit on this device is ${bytes(LIMITS.fileBytes)}.`, 'Import a smaller copy.')
  const buf = new Uint8Array(await file.arrayBuffer())
  const kind = sniff(buf)
  if (kind === 'unknown') throw new UserError('This is not a supported image file.', 'Use PNG, JPG, WebP, HEIC, AVIF, BMP or TIFF.')
  const hs = headerSize(buf, kind)
  if (hs) checkSize(hs.w, hs.h)
  const png = kind === 'png' ? inspectPng(buf) : null
  // Browsers happily show the top part of a cut-off file, so check for its end.
  if (png && !png.complete) throw new UserError('This PNG file is incomplete.', 'It was probably cut off while downloading or copying. Get the file again.')

  let rgba: Rgba
  try {
    if (kind === 'tiff') {
      try { rgba = await native(file) } catch (e) {
        if (e instanceof UserError) throw e
        const UTIF = (await import('utif2')).default
        const ifd = UTIF.decode(buf.buffer)[0] as { width: number; height: number; t256?: number[]; t257?: number[] }
        checkSize(ifd.t256?.[0] ?? 1, ifd.t257?.[0] ?? 1)
        UTIF.decodeImage(buf.buffer, ifd as never)
        rgba = { data: new Uint8ClampedArray(UTIF.toRGBA8(ifd as never)), w: ifd.width, h: ifd.height }
      }
    } else if (kind === 'heic') {
      try { rgba = await native(file) } catch (e) {
        if (e instanceof UserError) throw e
        const { heicTo } = await import('heic-to/csp')
        rgba = await native(await heicTo({ blob: file, type: 'image/png' }))
      }
    } else if (png?.plain && typeof DecompressionStream !== 'undefined') {
      try { rgba = await readPlainPng(png) } catch (e) { if (e instanceof RangeError) throw e; rgba = await native(file) }
    } else rgba = await native(file)
  } catch (e) {
    if (e instanceof UserError) throw e
    throw new UserError(`This ${NAMES[kind]} file could not be opened.`, 'It may be damaged, or this browser cannot decode it. Convert it to PNG or JPG and try again.')
  }
  let hasAlpha = false
  if (kind !== 'jpeg') {
    let clear = 0
    for (let p = 3; p < rgba.data.length; p += 4) if (rgba.data[p] < 250) clear++
    hasAlpha = clear > rgba.w * rgba.h * 0.002
  }
  return { rgba, kind, hasAlpha, exif: kind === 'jpeg' ? readExif(buf) : null }
}
