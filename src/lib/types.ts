export interface Rect { x: number; y: number; w: number; h: number }
export interface Rgba { data: Uint8ClampedArray; w: number; h: number }

export type RemovalMode = 'auto' | 'portrait' | 'product' | 'artwork' | 'multi' | 'precision'
export type ModelId = 'u2netp' | 'birefnet-lite'

/** Non-destructive mask adjustments, applied on top of the stored mask. */
export interface MaskParams {
  strength: number // -100..100, positive removes more
  smooth: number // 0..20 px
  feather: number // 0..50 px
  expand: number // -20..20 px, negative contracts
  decontaminate: number // 0..100 %, changes boundary colours
}

export interface EnhanceParams {
  brightness: number
  contrast: number
  saturation: number
  warmth: number
  tint: number
  whiteBalance: number
  sharpen: number
  detail: number
  denoise: number
  dejpeg: number
}

export type BgType = 'transparent' | 'solid' | 'gradient' | 'photo' | 'studio' | 'minimal' | 'abstract' | 'product'
export interface Background {
  type: BgType
  color: string
  color2: string
  angle: number
  opacity: number // 0..100
  blur: number // 0..100
  brightness: number // -100..100
  x: number // -100..100, photo position
  y: number
  zoom: number // 100..300
}
export interface Shadow { intensity: number; softness: number; distance: number; angle: number }
export interface Outline { width: number; color: string }
export interface CanvasSpec { mode: 'auto' | 'fixed'; w: number; h: number; margin: number }
export type Rotation = 0 | 90 | 180 | 270
export type Kernel = 'photo' | 'illustration' | 'anime' | 'graphic' | 'text' | 'print'

export interface DocState {
  mask: MaskParams
  enhance: EnhanceParams
  crop: Rect
  rot: Rotation
  flipH: boolean
  flipV: boolean
  canvas: CanvasSpec
  /** Subject placement: scale in %, offsets as a fraction of the canvas. */
  subject: { scale: number; dx: number; dy: number }
  bg: Background
  shadow: Shadow
  outline: Outline
  kernel: Kernel
  /** Original Integrity Mode: no colour, detail or edge-colour changes. */
  integrity: boolean
}

export const noMask: MaskParams = { strength: 0, smooth: 0, feather: 0, expand: 0, decontaminate: 0 }
export const noEnhance: EnhanceParams = {
  brightness: 0, contrast: 0, saturation: 0, warmth: 0, tint: 0, whiteBalance: 0, sharpen: 0, detail: 0, denoise: 0, dejpeg: 0,
}
export const noBg: Background = {
  type: 'transparent', color: '#ffffff', color2: '#c4b5fd', angle: 135, opacity: 100, blur: 0, brightness: 0, x: 0, y: 0, zoom: 100,
}

export function initialState(w: number, h: number): DocState {
  return {
    mask: { ...noMask },
    enhance: { ...noEnhance },
    crop: { x: 0, y: 0, w, h },
    rot: 0, flipH: false, flipV: false,
    canvas: { mode: 'auto', w: 4500, h: 5400, margin: 5 },
    subject: { scale: 100, dx: 0, dy: 0 },
    bg: { ...noBg },
    shadow: { intensity: 0, softness: 40, distance: 20, angle: 90 },
    outline: { width: 0, color: '#ffffff' },
    kernel: 'photo',
    integrity: false,
  }
}

export type ExportFormat = 'png' | 'jpeg' | 'webp'
export interface ExportSettings {
  format: ExportFormat
  width: number
  height: number
  quality: number // 1..100 for jpeg/webp
  dpi: number // 0 = do not write
  matte: string // solid colour used only where JPG needs one
  fastCompression: boolean
  exif: Uint8Array | null
}
export interface ExportResult {
  blob: Blob
  width: number
  height: number
  hasTransparency: boolean
  validated: 'decoded' | 'header'
}

/** Error whose message is written for the person using the app. */
export class UserError extends Error {
  constructor(message: string, public hint = '') { super(message); this.name = 'UserError' }
}
export const isAbort = (e: unknown) => e instanceof DOMException && e.name === 'AbortError'
