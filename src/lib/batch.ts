import { Zip, ZipPassThrough } from 'fflate'
import { safeName } from './codec'
import { decodeImage } from './decode'
import { exportImage, removeBackground } from './engine'
import { PRESETS } from './enhance'
import { Store } from './settings'
import { CANVASES, EXT, baseSize } from './sizes'
import { UserError, initialState, isAbort, type ExportFormat, type RemovalMode } from './types'

export interface BatchSettings {
  remove: boolean
  mode: RemovalMode
  enhance: string // preset id or ''
  scale: 1 | 2 | 4
  canvas: string // canvas id or ''
  bg: string // '' keeps transparency
  format: ExportFormat
  quality: number
}
export type JobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled'
export interface Job {
  id: string
  file: File
  status: JobStatus
  stage: string
  error: string
  own: BatchSettings | null // per-image override
  used: string // settings the result was made with
  result: Blob | null
  size: string
  name: string
}
export const batchSettings = new Store<BatchSettings>({ remove: true, mode: 'auto', enhance: '', scale: 1, canvas: '', bg: '', format: 'png', quality: 92 })
export const batch = new Store<{ jobs: Job[]; running: boolean }>({ jobs: [], running: false })
let ctl: AbortController | null = null

const patch = (id: string, p: Partial<Job>) => batch.set({ jobs: batch.get().jobs.map((j) => (j.id === id ? { ...j, ...p } : j)) })
export const patchJob = patch
export function addToBatch(files: File[]) {
  batch.set({ jobs: [...batch.get().jobs, ...files.map((file) => ({ id: crypto.randomUUID(), file, status: 'queued' as const, stage: '', error: '', own: null, used: '', result: null, size: '', name: '' }))] })
}
export const removeJob = (id: string) => batch.set({ jobs: batch.get().jobs.filter((j) => j.id !== id) })
export const clearBatch = () => batch.set({ jobs: [] })
export function moveJob(id: string, by: number) {
  const jobs = [...batch.get().jobs], i = jobs.findIndex((j) => j.id === id), k = i + by
  if (k < 0 || k >= jobs.length) return
  ;[jobs[i], jobs[k]] = [jobs[k], jobs[i]]
  batch.set({ jobs })
}
/** Queues again everything that did not finish, or whose settings have changed since. */
export function requeue(id?: string) {
  const s = batchSettings.get()
  batch.set({ jobs: batch.get().jobs.map((j) => (id ? j.id === id : j.status !== 'completed' || j.used !== JSON.stringify(j.own ?? s)) ? { ...j, status: 'queued', error: '', result: null, stage: '' } : j) })
}
export const applyToAll = (s: BatchSettings) => { batchSettings.set(s); batch.set({ jobs: batch.get().jobs.map((j) => ({ ...j, own: null })) }) }

async function process(job: Job, s: BatchSettings, signal: AbortSignal) {
  const stage = (x: string) => patch(job.id, { stage: x })
  stage('Opening image')
  const d = await decodeImage(job.file)
  signal.throwIfAborted()
  const { w, h } = d.rgba, state = initialState(w, h)
  let mask: Uint8Array | null = null
  if (s.remove && !d.hasAlpha) mask = (await removeBackground(d.rgba, s.mode, (x) => stage(x.label), signal)).mask
  const p = PRESETS.find((x) => x.id === s.enhance), c = CANVASES.find((x) => x.id === s.canvas)
  if (p) state.enhance = p.params
  if (c) state.canvas = { mode: 'fixed', w: c.w, h: c.h, margin: c.margin }
  if (s.bg) state.bg = { ...state.bg, type: 'solid', color: s.bg }
  const b = baseSize(state)
  const r = await exportImage(d.rgba, mask, state, null, { format: s.format, width: b.w * s.scale, height: b.h * s.scale, quality: s.quality, dpi: 0, matte: s.bg || '#ffffff', fastCompression: false, exif: null }, (_v, x) => stage(x), signal)
  return r
}

/** Runs one image at a time so full-size pictures never pile up in memory. */
export async function runBatch() {
  if (batch.get().running) return
  ctl = new AbortController()
  const signal = ctl.signal
  batch.set({ running: true })
  try {
    for (;;) {
      const job = batch.get().jobs.find((j) => j.status === 'queued')
      if (!job || signal.aborted) break
      const s = job.own ?? batchSettings.get()
      patch(job.id, { status: 'running', error: '' })
      try {
        const r = await process(job, s, signal)
        patch(job.id, { status: 'completed', stage: '', result: r.blob, size: `${r.width} × ${r.height}`, used: JSON.stringify(s), name: `${safeName(job.file.name)}.${EXT[s.format]}` })
      } catch (e) {
        if (isAbort(e)) patch(job.id, { status: 'cancelled', stage: '' })
        else patch(job.id, { status: 'failed', stage: '', error: e instanceof UserError ? `${e.message} ${e.hint}` : 'This image could not be processed.' })
      }
    }
  } finally { batch.set({ running: false }); ctl = null }
}
export function cancelBatch() {
  ctl?.abort()
  batch.set({ jobs: batch.get().jobs.map((j) => (j.status === 'queued' ? { ...j, status: 'cancelled' } : j)) })
}

/** Streams finished files into a ZIP in list order; repeated names get a number. */
export async function zipResults(): Promise<Blob> {
  const parts: BlobPart[] = [], used = new Set<string>()
  let fail: Error | null = null
  const zip = new Zip((err, d) => { if (err) fail = err; else parts.push(d as Uint8Array<ArrayBuffer>) })
  for (const j of batch.get().jobs) {
    if (!j.result) continue
    const dot = j.name.lastIndexOf('.')
    let name = j.name
    for (let n = 2; used.has(name.toLowerCase()); n++) name = `${j.name.slice(0, dot)}-${n}${j.name.slice(dot)}`
    used.add(name.toLowerCase())
    const f = new ZipPassThrough(name) // images are already compressed
    zip.add(f)
    f.push(new Uint8Array(await j.result.arrayBuffer()), true)
  }
  zip.end()
  if (fail) throw fail
  return new Blob(parts, { type: 'application/zip' })
}
