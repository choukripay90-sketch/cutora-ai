import { runPixel } from './engine'
import type { Rgba } from './types'

/** Re-fits the current mask to the photo's edges. */
export const refineOnly = (prob: Float32Array, pw: number, ph: number, src: Rgba, signal?: AbortSignal) =>
  runPixel<Uint8Array>({ op: 'refine', prob, pw, ph, src, opt: { radius: 5, eps: 2e-4, workSize: 1536 } }, { signal })
