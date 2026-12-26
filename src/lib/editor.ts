import { safeName } from './codec'
import { packMask, projects, unpackMask, type Project } from './db'
import { decodeImage } from './decode'
import { LIMITS } from './device'
import { exportImage, gainsOf, removeBackground, renderPreview, segment, shrink, pickModel, type Stage } from './engine'
import { History, fillPolygon, paintSegment, polygonBox, type BrushOptions } from './history'
import { findSubjects, labelAt, maskBounds, type Labels } from './mask'
import { layoutOf } from './render'
import { Store, settings } from './settings'
import { UserError, initialState, isAbort, noEnhance, type DocState, type ExportSettings, type Rect, type RemovalMode, type Rgba } from './types'

export interface Notice { kind: 'error' | 'info' | 'warn'; text: string; hint?: string }
export interface EditorView {
  id: string | null
  name: string
  w: number
  h: number
  state: DocState
  hasMask: boolean
  hasAlpha: boolean
  hasPhoto: boolean
  hasExif: boolean
  engine: string
  mode: RemovalMode
  enclosed: number
  busy: Stage | null
  notice: Notice | null
  saved: 'saved' | 'saving' | 'unsaved' | 'off'
  canUndo: boolean
  canRedo: boolean
  composed: boolean
  tick: number // changes whenever a preview canvas was redrawn
}
const blank: EditorView = {
  id: null, name: '', w: 0, h: 0, state: initialState(1, 1), hasMask: false, hasAlpha: false, hasPhoto: false, hasExif: false, engine: '', mode: 'auto',
  enclosed: 0, busy: null, notice: null, saved: 'off', canUndo: false, canRedo: false, composed: false, tick: 0,
}

const paint = (c: HTMLCanvasElement, img: Rgba) => {
  if (c.width !== img.w || c.height !== img.h) { c.width = img.w; c.height = img.h }
  c.getContext('2d')!.putImageData(new ImageData(img.data as Uint8ClampedArray<ArrayBuffer>, img.w, img.h), 0, 0)
}
export const needsCompose = (s: DocState) =>
  s.bg.type !== 'transparent' || s.canvas.mode === 'fixed' || s.shadow.intensity > 0 || s.outline.width > 0 || s.subject.scale !== 100 || s.subject.dx !== 0 || s.subject.dy !== 0

export class Editor extends Store<EditorView> {
  src: Rgba | null = null
  mask: Uint8Array = new Uint8Array(0)
  exif: Uint8Array | null = null
  /** Preview canvases: original pixels, cutout, finished composition. */
  readonly original = document.createElement('canvas')
  readonly cut = document.createElement('canvas')
  readonly composed = document.createElement('canvas')
  previewScale = 1
  private small: Rgba | null = null
  private cutData: Rgba | null = null
  private gains: [number, number, number] = [1, 1, 1]
  private photo: Rgba | null = null
  private photoBlob: Blob | null = null
  private file: Blob | null = null
  private fileName = ''
  private hist: History<DocState> | null = null
  private cover = new Uint8Array(0)
  private abort: AbortController | null = null
  private rendering = false
  private stale = false
  private epoch = 0
  private saveTimer = 0
  private meta: { created: number; folder: string } = { created: 0, folder: '' }
  private sourceSaved = false
  labels: Labels | null = null

  constructor() { super(blank) }
  get isOpen() { return this.src !== null }
  fail(e: unknown) {
    if (isAbort(e)) return
    const u = e instanceof UserError ? e : new UserError('Something went wrong with this image.', String((e as Error)?.message ?? e).slice(0, 160))
    this.set({ notice: { kind: 'error', text: u.message, hint: u.hint } })
  }

  /* ---- opening and closing */

  async open(file: Blob, name: string) {
    this.close()
    const token = this.epoch
    this.set({ ...blank, busy: { label: 'Opening image' }, name: safeName(name) })
    try {
      const d = await decodeImage(file)
      if (token !== this.epoch) return false
      this.file = file; this.fileName = name; this.exif = d.exif
      this.meta = { created: Date.now(), folder: '' }
      this.sourceSaved = false
      await this.attach(d.rgba, new Uint8Array(d.rgba.w * d.rgba.h).fill(255), initialState(d.rgba.w, d.rgba.h))
      this.set({ id: crypto.randomUUID(), hasAlpha: d.hasAlpha, hasExif: !!d.exif, busy: null, saved: settings.get().autosave ? 'unsaved' : 'off' })
      return true
    } catch (e) { if (token === this.epoch) { this.set({ busy: null }); this.fail(e) } return false }
  }

  async openProject(id: string) {
    this.close()
    this.set({ ...blank, busy: { label: 'Opening project' } })
    try {
      const p = await projects.get(id), source = await projects.blob<Blob>(id, 'source')
      if (!p || !source) throw new UserError('This project is no longer on this device.', 'The browser may have cleared its storage. Restore it from a .cutora backup if you have one.')
      const d = await decodeImage(source), n = d.rgba.w * d.rgba.h
      const packed = await projects.blob<Uint8Array>(id, 'mask')
      let mask: Uint8Array = packed ? await unpackMask(packed, n) : new Uint8Array(n).fill(255)
      if (mask.length !== n) mask = new Uint8Array(n).fill(255)
      const photo = p.hasPhoto ? await projects.blob<Blob>(id, 'photo') : undefined
      if (photo) { this.photo = (await decodeImage(photo)).rgba; this.photoBlob = photo }
      this.file = source; this.fileName = p.fileName; this.exif = d.exif; this.meta = { created: p.created, folder: p.folder }; this.sourceSaved = true
      await this.attach(d.rgba, mask, p.state)
      this.set({ id: p.id, name: p.name, hasMask: p.hasMask, hasAlpha: d.hasAlpha, hasExif: !!d.exif, hasPhoto: !!photo, engine: p.engine, busy: null, saved: 'saved' })
      return true
    } catch (e) { this.set({ busy: null }); this.fail(e); return false }
  }

  private async attach(src: Rgba, mask: Uint8Array, state: DocState) {
    this.src = src; this.mask = mask
    this.hist = new History(mask, src.w, src.h, LIMITS.historyBytes)
    this.previewScale = Math.min(1, Math.sqrt(LIMITS.previewPixels / (src.w * src.h)))
    const w = Math.max(1, Math.round(src.w * this.previewScale)), h = Math.max(1, Math.round(src.h * this.previewScale))
    this.small = this.previewScale === 1 ? src : await shrink(src, w, h)
    this.gains = await gainsOf(this.small)
    paint(this.original, this.small); paint(this.cut, this.small)
    this.set({ w: src.w, h: src.h, state })
    await this.refresh()
  }

  close() {
    this.abort?.abort(); this.epoch++
    clearTimeout(this.saveTimer)
    if (this.get().saved === 'unsaved' && this.src) void this.save()
    this.src = this.small = this.cutData = this.photo = this.photoBlob = this.file = this.exif = this.labels = null
    this.hist = null; this.mask = this.cover = new Uint8Array(0)
    this.set(blank)
  }

  /* ---- preview */

  /** Redraws previews in a worker. Only the newest request is kept. */
  async refresh() {
    if (this.rendering) { this.stale = true; return }
    this.rendering = true
    try {
      do {
        this.stale = false
        const { state, w, h, hasMask } = this.get(), token = this.epoch
        if (!this.small) break
        let compose: { w: number; h: number } | null = null
        if (needsCompose(state)) {
          const l = layoutOf(state), k = Math.min(1, Math.sqrt((LIMITS.previewPixels * 0.5) / (l.canvasW * l.canvasH)))
          compose = { w: Math.max(1, Math.round(l.canvasW * k)), h: Math.max(1, Math.round(l.canvasH * k)) }
        }
        const r = await renderPreview({ mask: hasMask ? this.mask : null, W: w, H: h, small: this.small, state, gains: this.gains, photo: state.bg.type === 'photo' ? this.photo : null, compose })
        if (token !== this.epoch) break
        if (this.hist?.active) { this.stale = false; break } // a stroke is in progress; it refreshes when it ends
        this.cutData = r.cut
        paint(this.cut, r.cut); paint(this.original, r.full)
        if (r.composed) paint(this.composed, r.composed)
        this.set({ composed: !!r.composed, tick: this.get().tick + 1 })
      } while (this.stale)
    } catch (e) { this.fail(e) } finally { this.rendering = false }
  }

  private drawLive(r: Rect) {
    const c = this.cutData, s = this.small
    if (!c || !s) return
    const { w: W, h: H } = this.get(), k = c.w / W
    const x0 = Math.max(0, Math.floor(r.x * k)), y0 = Math.max(0, Math.floor(r.y * k)), x1 = Math.min(c.w, Math.ceil((r.x + r.w) * k)), y1 = Math.min(c.h, Math.ceil((r.y + r.h) * k))
    if (x1 <= x0 || y1 <= y0) return
    const w = x1 - x0, h = y1 - y0, d = new ImageData(w, h)
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const p = ((y0 + y) * c.w + x0 + x) * 4, q = (y * w + x) * 4
      const m = this.mask[Math.min(H - 1, Math.floor((y0 + y + 0.5) / k)) * W + Math.min(W - 1, Math.floor((x0 + x + 0.5) / k))]
      c.data[p + 3] = (m * s.data[p + 3]) / 255
      d.data[q] = c.data[p]; d.data[q + 1] = c.data[p + 1]; d.data[q + 2] = c.data[p + 2]; d.data[q + 3] = c.data[p + 3]
    }
    this.cut.getContext('2d')!.putImageData(d, x0, y0)
    this.set({ tick: this.get().tick + 1 })
  }

  /* ---- changes */

  private changed() {
    this.labels = null
    this.set({ canUndo: this.hist!.canUndo, canRedo: this.hist!.canRedo })
    this.touchSave()
    void this.refresh()
  }
  private before: DocState | null = null
  /** Updates settings while a control is moving; call commit() when it settles. */
  live(patch: Partial<DocState>) {
    if (!this.src) return
    this.before ??= this.get().state
    this.set({ state: { ...this.get().state, ...patch } })
    void this.refresh()
  }
  commit(label: string, patch?: Partial<DocState>) {
    if (!this.hist || this.hist.active) return
    if (patch) { this.before ??= this.get().state; this.set({ state: { ...this.get().state, ...patch } }) }
    if (!this.before) return
    this.hist.begin(this.before)
    this.hist.commit(label, this.get().state)
    this.before = null
    this.changed()
  }
  private editMask(label: string, rect: Rect, fn: () => void) {
    if (!this.hist) return
    this.hist.begin(this.get().state)
    this.hist.touch(rect)
    fn()
    this.hist.commit(label, this.get().state)
    this.set({ hasMask: true })
    this.changed()
  }
  private whole = (): Rect => ({ x: 0, y: 0, w: this.get().w, h: this.get().h })

  undo() { this.step(this.hist?.undo()) }
  redo() { this.step(this.hist?.redo()) }
  private step(r: { state: DocState } | null | undefined) { if (r) { this.before = null; this.set({ state: r.state }); this.changed() } }
  /** Original Integrity: only transparency may change; colour and detail processing is switched off. */
  setIntegrity(on: boolean) {
    const s = this.get().state
    this.commit(on ? 'Integrity on' : 'Integrity off', on ? { integrity: true, enhance: { ...noEnhance }, mask: { ...s.mask, decontaminate: 0 } } : { integrity: false })
  }
  /** Returns the picture to its imported state (undoable). */
  reset() {
    const { w, h } = this.get()
    this.hist!.begin(this.get().state); this.hist!.touch(this.whole())
    this.mask.fill(255)
    const state = initialState(w, h)
    this.set({ state })
    this.hist!.commit('Reset', state)
    this.changed()
  }

  /* ---- background removal */

  cancel() { this.abort?.abort() }
  private async task(fn: (signal: AbortSignal, stage: (s: Stage) => void) => Promise<void>) {
    if (!this.src || this.get().busy) return false
    const a = (this.abort = new AbortController())
    this.set({ notice: null, busy: { label: 'Analyzing image' } })
    try { await fn(a.signal, (busy) => { if (!a.signal.aborted) this.set({ busy }) }); return true } catch (e) { this.fail(e); return false } finally { if (this.abort === a) { this.abort = null; this.set({ busy: null }) } }
  }

  remove(mode: RemovalMode, clearEnclosed = false) {
    return this.task(async (signal, stage) => {
      const r = await removeBackground(this.src!, mode, stage, signal, { clearEnclosed })
      if (signal.aborted) return
      stage({ label: 'Preparing transparent image' })
      this.editMask('Remove background', this.whole(), () => this.mask.set(r.mask))
      if (mode === 'artwork' && !this.get().state.integrity) this.setIntegrity(true)
      this.set({ engine: `${r.engine}, ${(r.ms / 1000).toFixed(1)} s`, mode, enclosed: r.enclosedAreas, notice: r.warnings.length ? { kind: 'warn', text: r.warnings.join(' ') } : null })
    })
  }

  /** Runs the AI on a hand-drawn area only and puts the result there. */
  detectIn(pts: { x: number; y: number }[]) {
    return this.task(async (signal, stage) => {
      const { w: W, h: H } = this.get(), src = this.src!, b = polygonBox(pts, W, H)
      if (b.w < 16 || b.h < 16) throw new UserError('That area is too small.', 'Draw a larger loop around the subject.')
      const data = new Uint8ClampedArray(b.w * b.h * 4)
      for (let y = 0; y < b.h; y++) data.set(src.data.subarray(((b.y + y) * W + b.x) * 4, ((b.y + y) * W + b.x + b.w) * 4), y * b.w * 4)
      const mode = this.get().mode === 'artwork' ? 'auto' : this.get().mode
      const r = await removeBackground({ data, w: b.w, h: b.h }, mode, stage, signal)
      this.editMask('Find subject in area', b, () => fillPolygon(pts, W, H, (p) => { const x = p % W, y = (p - x) / W; this.mask[p] = r.mask[(y - b.y) * b.w + x - b.x] }))
    })
  }

  refineEdges() {
    return this.task(async (signal, stage) => {
      stage({ label: 'Refining edges' })
      const { w: W, h: H } = this.get(), k = Math.min(1, 1024 / Math.max(W, H)), pw = Math.round(W * k), ph = Math.round(H * k)
      const prob = new Float32Array(pw * ph)
      for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) prob[y * pw + x] = this.mask[Math.floor(y / k) * W + Math.floor(x / k)] / 255
      const { refineOnly } = await import('./refine')
      const m = await refineOnly(prob, pw, ph, this.src!, signal)
      this.editMask('Refine edges', this.whole(), () => this.mask.set(m))
    })
  }

  /* ---- brushes and selections (source pixel coordinates) */

  private last = { x: 0, y: 0 }
  private brush: BrushOptions | null = null
  strokeStart(x: number, y: number, o: Omit<BrushOptions, 'accept'>, magic: number | null) {
    if (!this.hist || !this.src || this.hist.active || this.get().busy) return
    if (this.before) this.commit('Adjust')
    if (this.cover.length !== this.mask.length) this.cover = new Uint8Array(this.mask.length); else this.cover.fill(0)
    this.brush = { ...o }
    if (magic !== null) {
      const d = this.src.data, W = this.get().w, sx = Math.round(x), sy = Math.round(y)
      let r = 0, g = 0, b = 0, n = 0
      for (let yy = sy - 2; yy <= sy + 2; yy++) for (let xx = sx - 2; xx <= sx + 2; xx++) if (xx >= 0 && yy >= 0 && xx < W && yy < this.get().h) { const p = (yy * W + xx) * 4; r += d[p]; g += d[p + 1]; b += d[p + 2]; n++ }
      if (!n) return
      r /= n; g /= n; b /= n
      const tol = 12 + magic * 1.6
      this.brush.accept = (p) => { const q = p * 4, e = Math.hypot(d[q] - r, d[q + 1] - g, d[q + 2] - b); return e < tol ? 1 : e > tol * 1.5 ? 0 : 1 - (e - tol) / (tol * 0.5) }
    }
    this.hist.begin(this.get().state)
    this.last = { x, y }
    this.strokeTo(x, y)
  }
  strokeTo(x: number, y: number) {
    if (!this.hist?.active || !this.brush) return
    const r = paintSegment(this.hist, this.cover, this.get().w, this.get().h, this.last.x, this.last.y, x, y, this.brush)
    this.last = { x, y }
    if (r) this.drawLive(r)
  }
  strokeEnd(label: string) {
    if (!this.hist?.active) return
    this.hist.commit(label, this.get().state)
    this.brush = null
    this.set({ hasMask: true })
    this.changed()
  }

  fillArea(pts: { x: number; y: number }[], value: 0 | 255) {
    const { w, h } = this.get()
    this.editMask(value ? 'Restore area' : 'Remove area', polygonBox(pts, w, h), () => fillPolygon(pts, w, h, (p) => { this.mask[p] = value }))
  }
  subjects() { return (this.labels ??= findSubjects(this.mask, this.get().w, this.get().h)) }
  subjectAt(x: number, y: number) { const l = this.subjects(); return labelAt(l, x, y, this.get().w, this.get().h) }
  /** Keeps only the chosen connected subjects, or removes them. */
  applySubjects(ids: Set<number>, keep: boolean) {
    const l = this.subjects(), { w, h } = this.get()
    this.editMask(keep ? 'Keep selected subjects' : 'Remove selected subjects', this.whole(), () => {
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * w + x; if (this.mask[p] && ids.has(labelAt(l, x, y, w, h)) !== keep) this.mask[p] = 0 }
    })
  }
  trim() {
    const b = maskBounds(this.alphaMask(), this.get().w, this.get().h)
    if (!b) return this.set({ notice: { kind: 'error', text: 'The image is fully transparent, so there is nothing to trim to.' } })
    this.commit('Trim to artwork', { crop: b })
  }
  /** Mask combined with transparency already in the source. */
  private alphaMask() {
    if (!this.get().hasAlpha) return this.mask
    const m = this.mask.slice()
    for (let i = 0; i < m.length; i++) if (this.src!.data[i * 4 + 3] < 8) m[i] = 0
    return m
  }

  /* ---- replacement photo */

  async setPhoto(file: Blob) {
    try {
      const d = await decodeImage(file)
      this.photo = d.rgba; this.photoBlob = file
      this.set({ hasPhoto: true })
      this.commit('Background photo', { bg: { ...this.get().state.bg, type: 'photo', x: 0, y: 0, zoom: 100 } })
      void this.refresh()
    } catch (e) { this.fail(e) }
  }

  /* ---- export and saving */

  export(out: ExportSettings, onProgress: (v: number, s: string) => void, signal?: AbortSignal) {
    const { state, hasMask } = this.get()
    return exportImage(this.src!, hasMask ? this.mask : null, state, state.bg.type === 'photo' ? this.photo : null, out, onProgress, signal)
  }

  rename(name: string) { this.set({ name: safeName(name + '.x') }); this.touchSave() }
  private touchSave() {
    if (!settings.get().autosave) return
    this.set({ saved: 'unsaved' })
    clearTimeout(this.saveTimer)
    this.saveTimer = window.setTimeout(() => void this.save(), 1500)
  }
  async save() {
    const v = this.get(), file = this.file
    if (!v.id || !file || !this.src) return
    const token = this.epoch, mask = this.mask, photo = this.photoBlob, first = !this.sourceSaved
    this.set({ saved: 'saving' })
    try {
      const thumb = await this.thumb()
      const p: Project = { id: v.id, name: v.name, folder: this.meta.folder, created: this.meta.created, updated: Date.now(), w: v.w, h: v.h, fileName: this.fileName, hasMask: v.hasMask, hasPhoto: !!photo, engine: v.engine, state: v.state, thumb }
      const existing = first ? null : await projects.get(v.id)
      if (existing) p.folder = existing.folder
      await projects.put(p, { mask: v.hasMask ? await packMask(mask) : undefined, photo, ...(first || !existing ? { source: file } : {}) })
      if (token === this.epoch) { this.sourceSaved = true; if (this.get().saved === 'saving') this.set({ saved: 'saved' }) }
    } catch (e) { if (token === this.epoch) { this.set({ saved: 'unsaved' }); this.fail(e) } }
  }
  private thumb(): Promise<Blob | null> {
    const s = this.get().composed ? this.composed : this.cut
    const k = Math.min(1, 360 / Math.max(s.width, s.height)), c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(s.width * k)); c.height = Math.max(1, Math.round(s.height * k))
    const g = c.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    g.drawImage(s, 0, 0, c.width, c.height)
    return new Promise((r) => c.toBlob(r, 'image/png'))
  }
}

export const editor = new Editor()
export { pickModel, segment }
