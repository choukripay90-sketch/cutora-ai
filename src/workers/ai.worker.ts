/// <reference lib="webworker" />
import * as ort from 'onnxruntime-web/webgpu'
import { resizeBilinear } from '../lib/filters'
import { rgbPlanes } from '../lib/mask'
import type { ModelId, Rect, Rgba } from '../lib/types'

interface Part { path: string; bytes: number; sha256: string }
type Manifest = Record<string, { bytes: number; sha256: string; parts: Part[] }>
export interface SegmentRequest { id: number; op: 'segment' | 'preload'; base: string; model: ModelId; image?: Rgba; allowGpu: boolean; dualPass: boolean }
export type SegmentEvent =
  | { id: number; type: 'state'; state: 'download' | 'load' | 'detect' | 'detail'; loaded?: number; total?: number }
  | { id: number; type: 'done'; prob?: Float32Array; w?: number; h?: number; backend: string; peak?: number; ms: number }
  | { id: number; type: 'error'; code: 'network' | 'memory' | 'model' | 'gpu'; message: string }

const CACHE = 'cutora-engine-v1'
const send = (m: SegmentEvent, t: Transferable[] = []) => (self as unknown as Worker).postMessage(m, t)
class NetError extends Error {}
/** The large model runs only on WebGPU with 16-bit floats: on the CPU it exceeds the 4 GB WebAssembly limit. */
class GpuError extends Error {}

let manifest: Manifest | null = null
const sessions = new Map<ModelId, { s: ort.InferenceSession; backend: string }>()
let runtimeReady = ''

async function getManifest(base: string): Promise<Manifest> {
  if (manifest) return manifest
  const url = base + 'engine/manifest.json'
  const store = await caches.open(CACHE).catch(() => null)
  try {
    const r = await fetch(url, { cache: 'no-cache' })
    if (!r.ok) throw new NetError(String(r.status))
    await store?.put(url, r.clone())
    manifest = await r.json()
  } catch {
    const hit = await store?.match(url)
    if (!hit) throw new NetError('manifest')
    manifest = await hit.json()
  }
  return manifest!
}

/** Loads an asset from the versioned cache, or downloads it with real byte progress and a hash check. */
async function asset(name: string, base: string, onBytes: (n: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const entry = (await getManifest(base))[name]
  if (!entry) throw new Error(`Missing asset ${name}`)
  const store = await caches.open(CACHE).catch(() => null)
  const out = new Uint8Array(entry.bytes)
  let at = 0
  for (const part of entry.parts) {
    const url = base + 'engine/' + part.path
    let data: Uint8Array<ArrayBuffer> | null = null
    const hit = await store?.match(url)
    if (hit) data = new Uint8Array(await hit.arrayBuffer())
    for (let attempt = 0; !data; attempt++) {
      let got = 0
      try {
        const r = await fetch(url)
        if (!r.ok || !r.body) throw new Error(String(r.status))
        const buf = new Uint8Array(part.bytes), rd = r.body.getReader()
        for (;;) {
          const { done, value } = await rd.read()
          if (done) break
          buf.set(value, got); got += value.length; onBytes(value.length)
        }
        if (got !== part.bytes) throw new Error('short read')
        const h = [...new Uint8Array(await crypto.subtle.digest('SHA-256', buf))].map((x) => x.toString(16).padStart(2, '0')).join('')
        if (h !== part.sha256) throw new Error('hash mismatch')
        data = buf
        await store?.put(url, new Response(buf, { headers: { 'Content-Type': 'application/octet-stream' } })).catch(() => {})
      } catch (e) {
        onBytes(-got)
        if (attempt >= 2) throw new NetError(String(e))
        await new Promise((r) => setTimeout(r, 800 * (attempt + 1)))
      }
    }
    out.set(data, at); at += part.bytes
  }
  return out
}

async function pending(names: string[], base: string) {
  const m = await getManifest(base), store = await caches.open(CACHE).catch(() => null)
  let total = 0
  for (const n of names) for (const p of m[n]?.parts ?? []) if (!(await store?.match(base + 'engine/' + p.path))) total += p.bytes
  return total
}

async function gpuUsable() {
  try {
    const gpu = (navigator as { gpu?: { requestAdapter(): Promise<{ features: Set<string>; limits: { maxBufferSize: number } } | null> } }).gpu
    const a = await gpu?.requestAdapter()
    return !!a && a.features.has('shader-f16')
  } catch { return false }
}

async function session(req: SegmentRequest) {
  const have = sessions.get(req.model)
  if (have) return have
  // The small model is fast on the CPU everywhere. Check for WebGPU before downloading the large one.
  const gpu = req.model === 'birefnet-lite'
  if (gpu && !(req.allowGpu && (await gpuUsable()))) throw new GpuError('WebGPU with shader-f16 is not available')
  const runtime = runtimeReady || (gpu ? 'ort-wasm-simd-threaded.asyncify' : 'ort-wasm-simd-threaded')
  const total = await pending(runtimeReady ? [req.model] : [runtime, req.model], req.base)
  let loaded = 0
  const onBytes = (n: number) => { loaded += n; send({ id: req.id, type: 'state', state: 'download', loaded, total }) }
  if (total) onBytes(0)
  if (!runtimeReady) {
    ort.env.logLevel = 'error'
    ort.env.wasm.wasmBinary = (await asset(runtime, req.base, onBytes)).buffer
    ort.env.wasm.wasmPaths = { mjs: `${req.base}engine/${runtime}.mjs` }
    ort.env.wasm.numThreads = self.crossOriginIsolated ? Math.min(8, Math.max(1, (navigator.hardwareConcurrency || 2) - 1)) : 1
    runtimeReady = runtime
  }
  const model = await asset(req.model, req.base, onBytes)
  send({ id: req.id, type: 'state', state: 'load' })
  const s = await ort.InferenceSession.create(model, { executionProviders: [gpu ? 'webgpu' : 'wasm'], logSeverityLevel: 3 })
  // Keep a single model in memory.
  for (const [k, v] of sessions) { await v.s.release().catch(() => {}); sessions.delete(k) }
  const made = { s, backend: gpu ? 'WebGPU' : `CPU, ${ort.env.wasm.numThreads} thread${ort.env.wasm.numThreads === 1 ? '' : 's'}` }
  sessions.set(req.model, made)
  return made
}

const SIZE: Record<ModelId, number> = { u2netp: 320, 'birefnet-lite': 1024 }
const MEAN = [0.485, 0.456, 0.406], STD = [0.229, 0.224, 0.225]

function cropOf(src: Rgba, r: Rect): Rgba {
  const data = new Uint8ClampedArray(r.w * r.h * 4)
  for (let y = 0; y < r.h; y++) data.set(src.data.subarray(((r.y + y) * src.w + r.x) * 4, ((r.y + y) * src.w + r.x + r.w) * 4), y * r.w * 4)
  return { data, w: r.w, h: r.h }
}

async function infer(s: ort.InferenceSession, model: ModelId, img: Rgba) {
  const N = SIZE[model]
  const planes = rgbPlanes(img, N, N)
  const input = new Float32Array(3 * N * N)
  let k = 1
  if (model === 'u2netp') { let mx = 1e-6; for (const p of planes) for (const v of p) if (v > mx) mx = v; k = 1 / mx }
  for (let c = 0; c < 3; c++) for (let i = 0, o = c * N * N; i < N * N; i++) input[o + i] = (planes[c][i] * k - MEAN[c]) / STD[c]
  const t = new ort.Tensor('float32', input, [1, 3, N, N])
  const res = await s.run({ [s.inputNames[0]]: t })
  const raw = (await res[s.outputNames[0]].getData()) as Float32Array
  const out = Float32Array.from(raw)
  for (const v of Object.values(res)) v.dispose()
  let lo = Infinity, hi = -Infinity
  for (const v of out) { if (v < lo) lo = v; if (v > hi) hi = v }
  if (model === 'birefnet-lite') { // this model returns logits
    for (let i = 0; i < out.length; i++) out[i] = 1 / (1 + Math.exp(-out[i]))
    hi = 1 / (1 + Math.exp(-hi)); lo = 1 / (1 + Math.exp(-lo))
  }
  if (model === 'u2netp' && hi > 0.3) for (let i = 0; i < out.length; i++) out[i] = (out[i] - lo) / (hi - lo)
  return { prob: out, peak: hi, N }
}

self.onmessage = async (e: MessageEvent<SegmentRequest>) => {
  const req = e.data, t0 = performance.now()
  try {
    const { s, backend } = await session(req)
    if (req.op === 'preload' || !req.image) { send({ id: req.id, type: 'done', backend, ms: performance.now() - t0 }); return }
    const t1 = performance.now()
    send({ id: req.id, type: 'state', state: 'detect' })
    const img = req.image
    const first = await infer(s, req.model, img)
    let prob: Float32Array = first.prob, w = first.N, h = first.N
    if (req.dualPass && first.peak > 0.3) {
      // Second look at the subject alone, so small subjects use the model's full input resolution.
      let x0 = w, y0 = h, x1 = -1, y1 = -1
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (prob[y * w + x] > 0.4) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
      const bw = (x1 - x0 + 1) / w, bh = (y1 - y0 + 1) / h
      if (x1 > 0 && bw * bh < 0.6 && bw * bh > 0.004) {
        send({ id: req.id, type: 'state', state: 'detail' })
        const px = bw * 0.18 + 0.02, py = bh * 0.18 + 0.02
        const fx0 = Math.max(0, x0 / w - px), fy0 = Math.max(0, y0 / h - py), fx1 = Math.min(1, (x1 + 1) / w + px), fy1 = Math.min(1, (y1 + 1) / h + py)
        const r: Rect = { x: Math.floor(fx0 * img.w), y: Math.floor(fy0 * img.h), w: 0, h: 0 }
        r.w = Math.max(8, Math.floor(fx1 * img.w) - r.x); r.h = Math.max(8, Math.floor(fy1 * img.h) - r.y)
        r.w = Math.min(r.w, img.w - r.x); r.h = Math.min(r.h, img.h - r.y)
        const second = await infer(s, req.model, cropOf(img, r))
        const M = 768, up = resizeBilinear(prob, w, h, M, M)
        const cx = Math.round((r.x / img.w) * M), cy = Math.round((r.y / img.h) * M), cw = Math.max(1, Math.round((r.w / img.w) * M)), ch = Math.max(1, Math.round((r.h / img.h) * M))
        const fine = resizeBilinear(second.prob, second.N, second.N, cw, ch)
        // Only accept it when both looks agree on the subject.
        let inter = 0, uni = 0
        for (let y = 0; y < ch && cy + y < M; y++) for (let x = 0; x < cw && cx + x < M; x++) { const a = up[(cy + y) * M + cx + x] > 0.5, b = fine[y * cw + x] > 0.5; if (a && b) inter++; if (a || b) uni++ }
        if (uni && inter / uni > 0.7) {
          for (let y = 0; y < ch && cy + y < M; y++) for (let x = 0; x < cw && cx + x < M; x++) {
            const edge = Math.min(cx > 0 ? x : 99, cy > 0 ? y : 99, cx + cw < M ? cw - 1 - x : 99, cy + ch < M ? ch - 1 - y : 99)
            const k = Math.min(1, edge / 8), i = (cy + y) * M + cx + x
            up[i] = up[i] * (1 - k) + fine[y * cw + x] * k
          }
          prob = up; w = h = M
        }
      }
    }
    send({ id: req.id, type: 'done', prob, w, h, backend, peak: first.peak, ms: performance.now() - t1 }, [prob.buffer as ArrayBuffer])
  } catch (err) {
    const message = String((err as Error)?.message ?? err)
    const code = err instanceof NetError || /Failed to fetch|Importing a module script failed|error loading dynamically/i.test(message) ? 'network' : err instanceof GpuError || (req.model === 'birefnet-lite' && !/memory|alloc/i.test(message)) ? 'gpu' : /memory|alloc|OOM|bad_alloc|RangeError/i.test(message) ? 'memory' : 'model'
    send({ id: req.id, type: 'error', code, message: message.slice(0, 300) })
  }
}
