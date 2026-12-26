import type { SegmentEvent, SegmentRequest } from '../workers/ai.worker'
import type { PixelJob, PreviewResult } from '../workers/pixel.worker'
import { LIMITS, isMobile, mp } from './device'
import type { ArtworkResult } from './mask'
import { capability, chooseModel, type Capability } from './model'
import { settings } from './settings'
import { UserError, type DocState, type ExportResult, type ExportSettings, type ModelId, type RemovalMode, type Rgba } from './types'

/* ------------------------------------------------ worker plumbing */

const aborted = () => new DOMException('Cancelled', 'AbortError')

/** One worker, one job at a time. Aborting really stops the work by ending the worker. */
class Lane {
  private worker: Worker | null = null
  private tail: Promise<unknown> = Promise.resolve()
  private n = 0
  private key = ''
  constructor(private make: () => Worker) {}
  run<T>(start: (w: Worker, id: number) => void, onMessage: (m: any, resolve: (v: T) => void, reject: (e: unknown) => void) => void, signal?: AbortSignal, timeout = 0, key = ''): Promise<T> {
    const job = () => new Promise<T>((resolve, reject) => {
      if (signal?.aborted) return reject(aborted())
      if (key !== this.key) { this.reset(); this.key = key } // each model gets a fresh runtime, freeing the previous one
      const w = (this.worker ??= this.make()), id = ++this.n
      let timer = 0
      const end = () => { clearTimeout(timer); w.onmessage = null; w.onerror = null; signal?.removeEventListener('abort', stop) }
      const kill = (e: unknown) => { end(); this.reset(); reject(e) }
      const stop = () => kill(aborted())
      signal?.addEventListener('abort', stop)
      if (timeout) timer = window.setTimeout(() => kill(new UserError('Processing took too long and was stopped.', 'Try again, or choose the Fast model.')), timeout)
      w.onerror = (e) => { e.preventDefault(); kill(new UserError('The image engine stopped unexpectedly.', 'This is usually low memory. Close other tabs, then retry or use a smaller image.')) }
      w.onmessage = (e) => { if (e.data.id === id) onMessage(e.data, (v) => { end(); resolve(v) }, (x) => { end(); reject(x) }) }
      try { start(w, id) } catch { kill(new UserError('There is not enough free memory for this image.', 'Close other tabs or use a smaller image.')) }
    })
    const p = this.tail.then(job, job)
    this.tail = p.catch(() => {})
    return p
  }
  reset() { this.worker?.terminate(); this.worker = null }
}

const aiLane = new Lane(() => new Worker(new URL('../workers/ai.worker.ts', import.meta.url), { type: 'module' }))
const makePixel = () => new Worker(new URL('../workers/pixel.worker.ts', import.meta.url), { type: 'module' })
const workLane = new Lane(makePixel)
const previewLane = new Lane(makePixel)

function pixel<T>(job: PixelJob, opt: { signal?: AbortSignal; lane?: Lane; onProgress?: (v: number, stage: string) => void } = {}): Promise<T> {
  return (opt.lane ?? workLane).run<T>((w, id) => w.postMessage({ id, job }), (m, ok, fail) => {
    if (m.type === 'progress') opt.onProgress?.(m.value, m.stage)
    else if (m.type === 'done') ok(m.result)
    else fail(explain(m.message))
  }, opt.signal)
}

export const runPixel = pixel

function explain(msg: string): UserError {
  if (/canvas-limit|InvalidState|convertToBlob|encod/i.test(msg)) return new UserError('This browser cannot create a JPG or WebP that large.', 'Export as PNG, which has no such limit here, or choose a smaller size.')
  if (/format-unsupported/.test(msg)) return new UserError('This browser cannot write that file format.', 'Export as PNG instead.')
  if (/validation/.test(msg)) return new UserError('The exported file did not pass its check, so it was discarded.', 'Please export again, or choose a smaller size.')
  if (/memory|alloc|Array buffer|length/i.test(msg)) return new UserError('There is not enough free memory for this image.', 'Close other tabs or use a smaller size.')
  return new UserError('The image could not be processed.', msg.slice(0, 140))
}

/* ------------------------------------------------ segmentation */

export type Stage = { label: string; loaded?: number; total?: number }
export interface Matte {
  mask: Uint8Array
  engine: string
  model: ModelId | 'artwork'
  ms: number
  warnings: string[]
  enclosedAreas: number
}

/** What this browser's graphics processor can do. Checked once; cleared when a run fails. */
export const gpu: Capability = { ok: false, strong: false, failed: false }
export const gpuCheck = (async () => { try { Object.assign(gpu, capability(await (navigator as any).gpu?.requestAdapter())) } catch { /* stays unavailable */ } })()
export const pickModel = (mode: RemovalMode): ModelId => { const s = settings.get(); return chooseModel({ mode, quality: s.quality, allowGpu: s.gpu, gpu, mobile: isMobile }) }
class GpuUnavailable extends Error {}

/** Stable interface to the neural models; swap implementations here. */
export function segment(image: Rgba, model: ModelId, onStage: (s: Stage) => void, signal?: AbortSignal) {
  const base = new URL('./', document.baseURI).href
  return aiLane.run<{ prob: Float32Array; w: number; h: number; backend: string; peak: number; ms: number }>(
    (w, id) => w.postMessage({ id, op: 'segment', base, model, image, allowGpu: settings.get().gpu, dualPass: model === 'u2netp' } satisfies SegmentRequest),
    (m: SegmentEvent, ok, fail) => {
      if (m.type === 'state') onStage(
        m.state === 'download' ? { label: 'Downloading AI model', loaded: m.loaded, total: m.total }
        : m.state === 'load' ? { label: 'Starting AI model' }
        : m.state === 'detect' ? { label: 'Identifying foreground' } : { label: 'Looking closer at the subject' })
      else if (m.type === 'done') ok({ prob: m.prob!, w: m.w!, h: m.h!, backend: m.backend, peak: m.peak ?? 1, ms: m.ms })
      else fail(m.code === 'gpu' ? new GpuUnavailable(m.message) : m.code === 'network' ? new UserError('The AI model could not be downloaded.', 'Check your connection and try again. It is only downloaded once.')
        : m.code === 'memory' ? new UserError('This device ran out of memory while running the AI model.', model === 'birefnet-lite' ? 'Choose the Fast model in Settings and try again.' : 'Close other tabs and try again.')
        : new UserError('The AI model could not run on this device.', model === 'birefnet-lite' ? 'Choose the Fast model in Settings and try again.' : m.message))
    }, signal, 300000, model)
}

const PRECISE = { radius: 4, eps: 2e-4, workSize: 1536 }
const TUNING: Record<Exclude<RemovalMode, 'artwork'>, { radius: number; eps: number; workSize: number }> = {
  auto: { radius: 7, eps: 3e-4, workSize: 1024 },
  portrait: { radius: 11, eps: 5e-5, workSize: 1280 }, // wide band for hair
  product: { radius: 5, eps: 8e-4, workSize: 1280 }, // tight, crisp edges
  multi: { radius: 7, eps: 3e-4, workSize: 1024 },
  precision: PRECISE,
}

export async function removeBackground(src: Rgba, mode: RemovalMode, onStage: (s: Stage) => void, signal?: AbortSignal, opts: { clearEnclosed?: boolean } = {}): Promise<Matte> {
  const t0 = performance.now(), warnings: string[] = []
  if (mode === 'artwork') {
    onStage({ label: 'Analyzing image' })
    const a = await pixel<ArtworkResult | null>({ op: 'artwork', src, clearEnclosed: !!opts.clearEnclosed, tolerance: 30 }, { signal })
    if (a && a.removedShare > 0.01 && a.removedShare < 0.9998) {
      if (a.enclosedAreas && !opts.clearEnclosed) warnings.push(`${a.enclosedAreas} enclosed area${a.enclosedAreas === 1 ? ' matches' : 's match'} the background colour and ${a.enclosedAreas === 1 ? 'was' : 'were'} kept, because ${a.enclosedAreas === 1 ? 'it' : 'they'} could be part of your design.`)
      return { mask: a.mask, engine: 'Artwork analysis', model: 'artwork', ms: performance.now() - t0, warnings, enclosedAreas: a.enclosedAreas }
    }
    warnings.push('The backdrop is not one flat colour, so the AI model was used instead. Check fine lines and text.')
  }
  const m = mode === 'artwork' ? 'auto' : mode
  await gpuCheck
  let model = pickModel(m)
  if (mode === 'precision' && model === 'u2netp') warnings.push(
    settings.get().quality === 'fast' ? 'Settings are set to the Fast model, so it was used here too. Choose Automatic in Settings to allow the Precision model.'
    : gpu.failed ? 'The Precision model failed on this graphics processor, so the Fast model was used.'
    : !gpu.ok || !settings.get().gpu ? 'The Precision model needs a browser with WebGPU, which is not available here. The Fast model was used with finer edge settings.'
    : 'Phones use the Fast model with finer edge settings. You can allow the Precision model in Settings, but it may run out of memory.')
  let r: Awaited<ReturnType<typeof segment>>
  try { r = await segment(src, model, onStage, signal) } catch (e) {
    if (!(e instanceof GpuUnavailable)) throw e
    console.warn('Precision model failed on WebGPU:', e.message)
    gpu.ok = false; gpu.failed = true; model = 'u2netp'
    warnings.push('The Precision model could not run on this graphics processor, so the Fast model was used.')
    r = await segment(src, model, onStage, signal)
  }
  let on = 0, unsure = 0
  for (const v of r.prob) { if (v > 0.5) on++; if (v > 0.2 && v < 0.8) unsure++ }
  const share = on / r.prob.length
  if (r.peak < 0.35 || share < 0.0015)
    throw new UserError('No clear subject was found in this image.', 'Try another mode, or open it in the editor and paint the subject in by hand.')
  if (unsure > on * 0.3) warnings.push('The AI is unsure about parts of this image. The subject may blend into its background, so check the edges and correct them with Erase and Restore.')
  if (share > 0.97) warnings.push('Almost the whole image was treated as the subject. If that is wrong, use Select area to choose what to keep.')
  onStage({ label: 'Refining edges' })
  const tune = TUNING[m]
  const opt = model === 'birefnet-lite' ? { ...tune, radius: Math.max(3, Math.round(tune.radius * 0.6)), workSize: Math.max(1280, tune.workSize) } : tune
  const mask = await pixel<Uint8Array>({ op: 'refine', prob: r.prob, pw: r.w, ph: r.h, src, opt }, { signal })
  return { mask, engine: `${model === 'u2netp' ? 'U²-Netp' : 'BiRefNet-lite'} on ${r.backend}`, model, ms: performance.now() - t0, warnings, enclosedAreas: 0 }
}

export const analyzeArtwork = (src: Rgba, signal?: AbortSignal) => pixel<ArtworkResult | null>({ op: 'artwork', src, clearEnclosed: false, tolerance: 30 }, { signal })
export const shrink = (src: Rgba, w: number, h: number) => pixel<Rgba>({ op: 'shrink', src, w, h })
export const gainsOf = (src: Rgba) => pixel<[number, number, number]>({ op: 'gains', src })
export const renderPreview = (job: Omit<Extract<PixelJob, { op: 'preview' }>, 'op'>) => pixel<PreviewResult>({ op: 'preview', ...job }, { lane: previewLane })

export async function exportImage(src: Rgba, mask: Uint8Array | null, state: DocState, photo: Rgba | null, out: ExportSettings, onProgress: (v: number, s: string) => void, signal?: AbortSignal): Promise<ExportResult> {
  if (out.width * out.height > LIMITS.exportPixels)
    throw new UserError(`${out.width} × ${out.height} px (${mp(out.width, out.height)}) is more than this device can export safely.`, `The limit here is ${LIMITS.exportPixels / 1e6} MP. Choose a smaller size.`)
  return pixel<ExportResult>({ op: 'export', src, mask, state, photo, out }, { signal, onProgress })
}

export async function clearModelCache() { for (const k of await caches.keys()) if (k.startsWith('cutora-engine')) await caches.delete(k); aiLane.reset() }
export async function modelCacheInfo() {
  try {
    const c = await caches.open('cutora-engine-v1'), k = (await c.keys()).map((r) => r.url)
    return { fast: k.some((u) => u.includes('u2netp')), precision: k.filter((u) => u.includes('birefnet')).length >= 6 }
  } catch { return { fast: false, precision: false } }
}
