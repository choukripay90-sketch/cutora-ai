import type { Rect } from './types'

export const TILE = 256

interface Entry<S> { label: string; tiles: Map<number, { before: Uint8Array; after: Uint8Array }>; before: S; after: S; bytes: number }

/** Undo history that stores only the 256 px mask tiles an edit touched, never the whole image. */
export class History<S> {
  private done: Entry<S>[] = []
  private undone: Entry<S>[] = []
  private live: Map<number, Uint8Array> | null = null
  private start!: S
  constructor(public mask: Uint8Array, private W: number, private H: number, private limit: number) {}

  private each(r: Rect, fn: (i: number, x: number, y: number, w: number, h: number) => void) {
    const cols = Math.ceil(this.W / TILE)
    const x0 = Math.max(0, Math.floor(r.x / TILE)), y0 = Math.max(0, Math.floor(r.y / TILE))
    const x1 = Math.min(cols - 1, Math.floor((r.x + r.w - 1) / TILE)), y1 = Math.min(Math.ceil(this.H / TILE) - 1, Math.floor((r.y + r.h - 1) / TILE))
    for (let ty = y0; ty <= y1; ty++) for (let tx = x0; tx <= x1; tx++)
      fn(ty * cols + tx, tx * TILE, ty * TILE, Math.min(TILE, this.W - tx * TILE), Math.min(TILE, this.H - ty * TILE))
  }
  private read(x: number, y: number, w: number, h: number) {
    const t = new Uint8Array(w * h)
    for (let r = 0; r < h; r++) t.set(this.mask.subarray((y + r) * this.W + x, (y + r) * this.W + x + w), r * w)
    return t
  }
  begin(state: S) { this.live = new Map(); this.start = state }
  get active() { return this.live !== null }
  /** Must be called before changing mask pixels inside r. */
  touch(r: Rect) { this.each(r, (i, x, y, w, h) => { if (!this.live!.has(i)) this.live!.set(i, this.read(x, y, w, h)) }) }
  /** Visits touched tiles with their value from before the edit. */
  visit(r: Rect, fn: (before: Uint8Array, x: number, y: number, w: number, h: number) => void) { this.each(r, (i, x, y, w, h) => fn(this.live!.get(i)!, x, y, w, h)) }
  commit(label: string, state: S) {
    const tiles: Entry<S>['tiles'] = new Map()
    let bytes = 0
    this.each({ x: 0, y: 0, w: this.W, h: this.H }, (i, x, y, w, h) => {
      const before = this.live!.get(i)
      if (!before) return
      const after = this.read(x, y, w, h)
      if (before.every((v, k) => v === after[k])) return
      tiles.set(i, { before, after }); bytes += before.length * 2
    })
    this.live = null
    if (!tiles.size && this.start === state) return
    this.done.push({ label, tiles, before: this.start, after: state, bytes })
    this.undone = []
    let total = this.done.reduce((s, e) => s + e.bytes, 0)
    while (total > this.limit && this.done.length > 1) total -= this.done.shift()!.bytes
  }
  private apply(e: Entry<S>, side: 'before' | 'after') {
    this.each({ x: 0, y: 0, w: this.W, h: this.H }, (i, x, y, w, h) => {
      const t = e.tiles.get(i)
      if (t) for (let r = 0; r < h; r++) this.mask.set(t[side].subarray(r * w, (r + 1) * w), (y + r) * this.W + x)
    })
    return e[side]
  }
  undo() { const e = this.done.pop(); if (!e) return null; this.undone.push(e); return { state: this.apply(e, 'before'), label: e.label } }
  redo() { const e = this.undone.pop(); if (!e) return null; this.done.push(e); return { state: this.apply(e, 'after'), label: e.label } }
  get canUndo() { return this.done.length > 0 }
  get canRedo() { return this.undone.length > 0 }
}

export interface BrushOptions { target: 0 | 255; radius: number; hardness: number; opacity: number; accept?: (p: number) => number }

/** Paints one soft segment into the mask. `cover` accumulates per stroke so overlaps never darken twice. */
export function paintSegment<S>(h: History<S>, cover: Uint8Array, W: number, H: number, ax: number, ay: number, bx: number, by: number, o: BrushOptions): Rect | null {
  const R = o.radius + 1
  const x0 = Math.max(0, Math.floor(Math.min(ax, bx) - R)), y0 = Math.max(0, Math.floor(Math.min(ay, by) - R))
  const x1 = Math.min(W, Math.ceil(Math.max(ax, bx) + R)), y1 = Math.min(H, Math.ceil(Math.max(ay, by) + R))
  if (x1 <= x0 || y1 <= y0) return null
  const rect = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
  h.touch(rect)
  const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy
  const hard = o.radius * Math.min(0.99, o.hardness), soft = Math.max(1, o.radius - hard), op = o.opacity
  h.visit(rect, (before, tx, ty, tw, th) => {
    for (let y = Math.max(y0, ty); y < Math.min(y1, ty + th); y++)
      for (let x = Math.max(x0, tx); x < Math.min(x1, tx + tw); x++) {
        const px = x + 0.5 - ax, py = y + 0.5 - ay
        const t = len2 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0
        const d = Math.hypot(px - t * dx, py - t * dy)
        let c = d <= hard ? 1 : 1 - (d - hard) / soft
        if (c <= 0) continue
        c = c * c * (3 - 2 * c)
        const p = y * W + x
        if (o.accept) { c *= o.accept(p); if (c <= 0) continue }
        const v = Math.round(c * 255)
        if (v <= cover[p]) continue
        cover[p] = v
        const b = before[(y - ty) * tw + x - tx]
        h.mask[p] = Math.round(b + (o.target - b) * (v / 255) * op)
      }
  })
  return rect
}

/** Calls fn for every pixel inside a polygon (even-odd rule). */
export function fillPolygon(pts: { x: number; y: number }[], W: number, H: number, fn: (p: number) => void) {
  const ys = pts.map((p) => p.y)
  for (let y = Math.max(0, Math.floor(Math.min(...ys))); y < Math.min(H, Math.ceil(Math.max(...ys))); y++) {
    const c = y + 0.5, xs: number[] = []
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const a = pts[i], b = pts[j]
      if (a.y > c !== b.y > c) xs.push(a.x + ((c - a.y) / (b.y - a.y)) * (b.x - a.x))
    }
    xs.sort((a, b) => a - b)
    for (let i = 0; i + 1 < xs.length; i += 2)
      for (let x = Math.max(0, Math.round(xs[i])); x < Math.min(W, Math.round(xs[i + 1])); x++) fn(y * W + x)
  }
}
export function polygonBox(pts: { x: number; y: number }[], W: number, H: number): Rect {
  const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y)
  const x = Math.max(0, Math.floor(Math.min(...xs))), y = Math.max(0, Math.floor(Math.min(...ys)))
  return { x, y, w: Math.max(1, Math.min(W, Math.ceil(Math.max(...xs))) - x), h: Math.max(1, Math.min(H, Math.ceil(Math.max(...ys))) - y) }
}
