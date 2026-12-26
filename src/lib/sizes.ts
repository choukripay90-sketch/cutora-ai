import { layoutOf } from './render'
import type { DocState, ExportFormat } from './types'

/** Print canvases are editable starting points, not marketplace guarantees. */
export const CANVASES = [
  { id: 'tshirt', name: 'T-shirt', w: 4500, h: 5400, margin: 3 },
  { id: 'square', name: 'Square', w: 4500, h: 4500, margin: 3 },
  { id: 'large', name: 'Large square', w: 6000, h: 6000, margin: 3 },
  { id: 'sticker', name: 'Sticker', w: 3000, h: 3000, margin: 8 },
  { id: 'phone', name: 'Phone case', w: 1800, h: 3200, margin: 8 },
  { id: 'poster', name: 'Poster 2:3', w: 4800, h: 7200, margin: 0 },
]

export type SizeId = 'original' | '2x' | '4x' | '8x' | 'fhd' | '2k' | '4k' | '8k' | 'custom'
export const SIZES: { id: SizeId; name: string; long?: number; factor?: number }[] = [
  { id: 'original', name: 'Original', factor: 1 }, { id: '2x', name: '2×', factor: 2 }, { id: '4x', name: '4×', factor: 4 }, { id: '8x', name: '8×', factor: 8 },
  { id: 'fhd', name: 'Full HD', long: 1920 }, { id: '2k', name: '2K', long: 2560 }, { id: '4k', name: '4K', long: 3840 }, { id: '8k', name: '8K', long: 7680 },
]
export const baseSize = (s: DocState) => { const l = layoutOf(s); return { w: l.canvasW, h: l.canvasH } }
export function sizeFor(s: DocState, id: SizeId): { w: number; h: number } {
  const b = baseSize(s), z = SIZES.find((x) => x.id === id)
  const k = z?.long ? z.long / Math.max(b.w, b.h) : z?.factor ?? 1
  return { w: Math.max(1, Math.round(b.w * k)), h: Math.max(1, Math.round(b.h * k)) }
}

export interface ExportPreset { id: string; name: string; note: string; format: ExportFormat; quality: number; dpi: number; long?: number; square?: number }
export const EXPORT_PRESETS: ExportPreset[] = [
  { id: 'original', name: 'Original quality', note: 'Lossless PNG at full size', format: 'png', quality: 100, dpi: 0 },
  { id: 'print', name: 'Print ready', note: 'Lossless PNG tagged 300 DPI', format: 'png', quality: 100, dpi: 300 },
  { id: 'web', name: 'Web optimized', note: 'WebP, longest side up to 2000 px', format: 'webp', quality: 82, dpi: 0, long: 2000 },
  { id: 'social', name: 'Social media', note: 'JPG on a solid colour, 1080 px square', format: 'jpeg', quality: 90, dpi: 0, square: 1080 },
  { id: 'shop', name: 'E-commerce', note: 'JPG on a solid colour, 2000 px square', format: 'jpeg', quality: 92, dpi: 0, square: 2000 },
  { id: 'max', name: 'Maximum quality JPG', note: 'JPG at quality 100, full size', format: 'jpeg', quality: 100, dpi: 0 },
  { id: '4k', name: '4K', note: 'PNG, longest side 3840 px', format: 'png', quality: 100, dpi: 0, long: 3840 },
  { id: '8k', name: '8K', note: 'PNG, longest side 7680 px', format: 'png', quality: 100, dpi: 0, long: 7680 },
]
export const EXT: Record<ExportFormat, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' }
