import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from 'react'
import { editor } from '../lib/editor'
import { layoutOf, orientedSize } from '../lib/render'
import { useStore } from '../lib/settings'
import type { DocState, Rect } from '../lib/types'

export type Tool = 'pan' | 'erase' | 'restore' | 'magic' | 'lasso' | 'subjects' | 'crop' | 'move'
export type Compare = 'off' | 'slider' | 'side'
export type Backdrop = 'checker' | 'white' | 'gray' | 'black' | 'custom'
export interface BrushSettings { size: number; hardness: number; opacity: number; tolerance: number; magicRestores: boolean }
export interface Point { x: number; y: number }
export interface StageHandle { zoom: (k: number) => void; fit: () => void }

type M = [number, number, number, number, number, number]
/** Matrix from source pixels to the cropped, rotated and flipped picture. */
export function matrixOf(s: Pick<DocState, 'rot' | 'flipH' | 'flipV'>, c: Rect): M {
  let m: M = s.rot === 0 ? [1, 0, 0, 1, -c.x, -c.y] : s.rot === 90 ? [0, 1, -1, 0, c.h + c.y, -c.x] : s.rot === 180 ? [-1, 0, 0, -1, c.w + c.x, c.h + c.y] : [0, -1, 1, 0, -c.y, c.w + c.x]
  const w = s.rot % 180 ? c.h : c.w, h = s.rot % 180 ? c.w : c.h
  if (s.flipH) m = [-m[0], m[1], -m[2], m[3], w - m[4], m[5]]
  if (s.flipV) m = [m[0], -m[1], m[2], -m[3], m[4], h - m[5]]
  return m
}
export const applyM = (m: M, p: Point): Point => ({ x: m[0] * p.x + m[2] * p.y + m[4], y: m[1] * p.x + m[3] * p.y + m[5] })
export const invertM = (m: M, p: Point): Point => {
  const d = m[0] * m[3] - m[1] * m[2], x = p.x - m[4], y = p.y - m[5]
  return { x: (m[3] * x - m[2] * y) / d, y: (-m[1] * x + m[0] * y) / d }
}

let checker: HTMLCanvasElement | null = null
function checkerTile() {
  if (checker) return checker
  checker = document.createElement('canvas'); checker.width = checker.height = 32
  const g = checker.getContext('2d')!
  g.fillStyle = '#e9e8ef'; g.fillRect(0, 0, 32, 32); g.fillStyle = '#cfcdd9'; g.fillRect(0, 0, 16, 16); g.fillRect(16, 16, 16, 16)
  return checker
}

interface Props {
  ref?: Ref<StageHandle>
  tool: Tool
  brush: BrushSettings
  compare: Compare
  holdOriginal: boolean
  maskView: boolean
  backdrop: Backdrop
  backdropColor: string
  crop: Rect | null // in oriented, uncropped picture coordinates
  aspect: number | null
  onCrop: (r: Rect) => void
  lasso: Point[]
  onLasso: (p: Point[], done: boolean) => void
  selected: Set<number>
  onSubject: (id: number) => void
  safeArea: number | null
}

export function Stage(p: Props) {
  const v = useStore(editor)
  const canvas = useRef<HTMLCanvasElement>(null)
  const view = useRef({ z: 1, x: 0, y: 0 })
  const divider = useRef(0.5)
  const hover = useRef<Point | null>(null)
  const pointers = useRef(new Map<number, Point>())
  const action = useRef<null | { kind: 'pan' | 'paint' | 'lasso' | 'divider' | 'crop' | 'move' | 'pinch' | 'tap'; start: Point; handle?: string; rect?: Rect; sub?: { dx: number; dy: number }; moved?: boolean }>(null)
  const frame = useRef(0)
  const props = useRef(p); props.current = p
  const spare = useRef<HTMLCanvasElement | null>(null)

  // Brushes work on the picture itself; layout tools show the finished composition.
  const editing = ['erase', 'restore', 'magic', 'lasso', 'subjects', 'crop'].includes(p.tool)
  const showComposed = v.composed && !editing && !p.maskView
  const geo = useRef({ showComposed, v }); geo.current = { showComposed, v }

  function metrics() {
    const c = canvas.current!, { showComposed, v } = geo.current, q = props.current, s = v.state
    const W = c.clientWidth, H = c.clientHeight
    const whole: Rect = { x: 0, y: 0, w: v.w, h: v.h }
    const crop = q.tool === 'crop' ? whole : s.crop
    const lay = layoutOf(s)
    const o = orientedSize({ ...s, crop })
    const cw = showComposed ? lay.canvasW : o.w, ch = showComposed ? lay.canvasH : o.h
    const side = q.compare === 'side' && q.tool !== 'crop'
    const stacked = side && H > W
    const vw = side && !stacked ? W / 2 : W, vh = side && stacked ? H / 2 : H
    const pad = Math.min(28, W * 0.05)
    // Keep the fitted image clear of the swatches above and the toolbar below.
    const top = stacked ? pad : 50, bottom = stacked ? pad : 66, my = top + (vh - top - bottom) / 2
    const fit = Math.max(1e-4, Math.min((vw - pad * 2) / cw, (vh - top - bottom) / ch))
    const k = Math.max(1e-6, fit * view.current.z)
    return { W, H, vw, vh, side, stacked, cw, ch, k, ox: vw / 2 - (cw * k) / 2 + view.current.x, my, oy: my - (ch * k) / 2 + view.current.y, m: matrixOf(s, crop), lay, o, fit }
  }
  type G = ReturnType<typeof metrics>
  const local = (g: G, pt: Point): Point => ({ x: g.side && !g.stacked && pt.x > g.vw ? pt.x - g.vw : pt.x, y: g.stacked && pt.y > g.vh ? pt.y - g.vh : pt.y })
  const toContent = (g: G, pt: Point): Point => { const l = local(g, pt); return { x: (l.x - g.ox) / g.k, y: (l.y - g.oy) / g.k } }
  const toSource = (g: G, pt: Point) => invertM(g.m, toContent(g, pt))

  function draw() {
    frame.current = 0
    const c = canvas.current
    if (!c || !geo.current.v.w) return
    const { showComposed, v } = geo.current, q = props.current
    const dpr = Math.min(devicePixelRatio || 1, 2.5), g = metrics()
    const bw = Math.round(g.W * dpr), bh = Math.round(g.H * dpr)
    if (c.width !== bw || c.height !== bh) { c.width = bw; c.height = bh }
    const x = c.getContext('2d')!
    x.setTransform(dpr, 0, 0, dpr, 0, 0)
    x.clearRect(0, 0, g.W, g.H)
    const accent = '#8b5cf6'

    const pane = (px: number, py: number, original: boolean, clip?: [number, number]) => {
      x.save()
      x.beginPath(); x.rect(px, py, g.vw, g.vh); x.clip()
      x.translate(px + g.ox, py + g.oy)
      const w = g.cw * g.k, h = g.ch * g.k
      x.beginPath(); x.rect(clip ? clip[0] * w : 0, 0, clip ? (clip[1] - clip[0]) * w : w, h); x.clip()
      if (q.maskView && !original) { x.fillStyle = '#000'; x.fillRect(0, 0, w, h) }
      else if (q.backdrop === 'checker') { x.save(); x.translate(-g.ox % 32, -g.oy % 32); x.fillStyle = x.createPattern(checkerTile(), 'repeat')!; x.fillRect(-64, -64, w + 128 + Math.abs(g.ox), h + 128 + Math.abs(g.oy)); x.restore(); }
      else { x.fillStyle = q.backdrop === 'white' ? '#fff' : q.backdrop === 'black' ? '#000' : q.backdrop === 'gray' ? '#808080' : q.backdropColor; x.fillRect(0, 0, w, h) }
      x.imageSmoothingEnabled = g.k * editor.previewScale < 3
      x.imageSmoothingQuality = 'high'
      if (showComposed && !original) x.drawImage(editor.composed, 0, 0, w, h)
      else {
        x.scale(g.k, g.k)
        if (showComposed) { const s = g.lay.subject; x.translate(s.x, s.y); x.scale(s.w / g.o.w, s.h / g.o.h) }
        x.beginPath(); x.rect(0, 0, g.o.w, g.o.h); x.clip()
        x.transform(...g.m)
        x.scale(1 / editor.previewScale, 1 / editor.previewScale)
        let img: HTMLCanvasElement = original ? editor.original : editor.cut
        if (q.maskView && !original) {
          const t = (spare.current ??= document.createElement('canvas'))
          t.width = img.width; t.height = img.height
          const k = t.getContext('2d')!
          k.drawImage(img, 0, 0); k.globalCompositeOperation = 'source-in'; k.fillStyle = '#fff'; k.fillRect(0, 0, t.width, t.height)
          img = t
        }
        x.drawImage(img, 0, 0)
      }
      x.restore()
    }
    const cropping = q.tool === 'crop'
    if (q.holdOriginal) pane(0, 0, true)
    else if (g.side) {
      pane(0, 0, true); pane(g.stacked ? 0 : g.vw, g.stacked ? g.vh : 0, false)
      x.fillStyle = 'rgba(139,92,246,.7)'; g.stacked ? x.fillRect(0, g.vh - 1, g.W, 2) : x.fillRect(g.vw - 1, 0, 2, g.H)
      label(x, 'Original', 12, 12); label(x, 'Result', g.stacked ? 12 : g.vw + 12, g.stacked ? g.vh + 12 : 12)
    } else if (q.compare === 'slider' && !cropping) {
      const d = divider.current, at = g.ox + d * g.cw * g.k
      pane(0, 0, true, [0, d]); pane(0, 0, false, [d, 1])
      x.fillStyle = '#fff'; x.shadowColor = 'rgba(0,0,0,.5)'; x.shadowBlur = 6; x.fillRect(at - 1, 0, 2, g.H)
      x.beginPath(); x.arc(at, g.H / 2, 19, 0, 7); x.fill(); x.shadowBlur = 0
      x.strokeStyle = '#14141e'; x.lineWidth = 2; x.lineCap = 'round'; x.lineJoin = 'round'
      x.beginPath(); x.moveTo(at - 5, g.H / 2 - 5); x.lineTo(at - 10, g.H / 2); x.lineTo(at - 5, g.H / 2 + 5); x.moveTo(at + 5, g.H / 2 - 5); x.lineTo(at + 10, g.H / 2); x.lineTo(at + 5, g.H / 2 + 5); x.stroke()
      label(x, 'Original', 12, 12); label(x, 'Result', g.W - 66, 12)
    } else pane(0, 0, false)

    const src2screen = (pt: Point) => { const u = applyM(g.m, pt); return { x: g.ox + u.x * g.k, y: g.oy + u.y * g.k } }
    if (q.lasso.length) {
      x.beginPath(); q.lasso.forEach((pt, i) => { const u = src2screen(pt); i ? x.lineTo(u.x, u.y) : x.moveTo(u.x, u.y) })
      if (action.current?.kind !== 'lasso') x.closePath()
      x.fillStyle = 'rgba(139,92,246,.2)'; x.fill(); x.lineWidth = 3; x.strokeStyle = '#fff'; x.stroke(); x.lineWidth = 1.5; x.strokeStyle = accent; x.stroke()
    }
    if (q.tool === 'subjects' && v.hasMask) {
      for (const it of editor.subjects().items) {
        const a = src2screen({ x: it.box.x, y: it.box.y }), b = src2screen({ x: it.box.x + it.box.w, y: it.box.y + it.box.h })
        const on = q.selected.has(it.id)
        x.lineWidth = on ? 3 : 1.5; x.strokeStyle = on ? accent : 'rgba(20,20,30,.75)'; x.setLineDash(on ? [] : [6, 5])
        x.strokeRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)); x.setLineDash([])
        if (on) { x.fillStyle = 'rgba(139,92,246,.18)'; x.fillRect(Math.min(a.x, b.x), Math.min(a.y, b.y), Math.abs(b.x - a.x), Math.abs(b.y - a.y)) }
      }
    }
    if (cropping && q.crop) {
      const r = q.crop, X = g.ox + r.x * g.k, Y = g.oy + r.y * g.k, w = r.w * g.k, h = r.h * g.k
      x.fillStyle = 'rgba(10,10,15,.62)'; x.beginPath(); x.rect(g.ox, g.oy, g.cw * g.k, g.ch * g.k); x.rect(X, Y, w, h); x.fill('evenodd')
      x.strokeStyle = 'rgba(255,255,255,.4)'; x.lineWidth = 1; x.beginPath()
      for (const t of [1 / 3, 2 / 3]) { x.moveTo(X + w * t, Y); x.lineTo(X + w * t, Y + h); x.moveTo(X, Y + h * t); x.lineTo(X + w, Y + h * t) }
      x.stroke(); x.strokeStyle = '#fff'; x.lineWidth = 2; x.strokeRect(X, Y, w, h)
      x.fillStyle = '#fff'
      for (const [hx, hy] of [[0, 0], [1, 0], [0, 1], [1, 1], [0.5, 0], [0.5, 1], [0, 0.5], [1, 0.5]]) { x.beginPath(); x.arc(X + hx * w, Y + hy * h, 6, 0, 7); x.fill() }
    }
    if (q.safeArea && showComposed && !g.side) {
      const m = Math.min(g.cw, g.ch) * (q.safeArea / 100) * g.k
      x.strokeStyle = accent; x.lineWidth = 1.5; x.setLineDash([7, 6]); x.strokeRect(g.ox + m, g.oy + m, g.cw * g.k - 2 * m, g.ch * g.k - 2 * m); x.setLineDash([])
    }
    if (hover.current && ['erase', 'restore', 'magic'].includes(q.tool)) {
      const r = (q.brush.size / 2) * g.k
      x.beginPath(); x.arc(hover.current.x, hover.current.y, Math.max(2, r), 0, 7); x.lineWidth = 3; x.strokeStyle = 'rgba(0,0,0,.55)'; x.stroke(); x.lineWidth = 1.5; x.strokeStyle = q.tool === 'erase' ? '#f87171' : q.tool === 'restore' ? '#22c55e' : '#c4b5fd'; x.stroke()
    }
  }
  const schedule = () => { frame.current ||= requestAnimationFrame(draw) }
  useLayoutEffect(schedule)
  useEffect(() => {
    const ro = new ResizeObserver(schedule)
    ro.observe(canvas.current!)
    return () => { ro.disconnect(); cancelAnimationFrame(frame.current); frame.current = 0 }
  }, [])
  useEffect(() => { view.current = { z: 1, x: 0, y: 0 }; schedule() }, [v.id, showComposed, p.compare === 'side', p.tool === 'crop'])

  function zoomAt(f: number, at?: Point) {
    const g = metrics(), c = at ? local(g, at) : { x: g.vw / 2, y: g.my }
    const z = Math.min(40, Math.max(0.3, view.current.z * f)), r = z / view.current.z
    const cx = c.x - g.vw / 2, cy = c.y - g.my
    view.current = { z, x: cx - (cx - view.current.x) * r, y: cy - (cy - view.current.y) * r }
    schedule()
  }
  useImperativeHandle(p.ref, () => ({ zoom: (k) => zoomAt(k), fit: () => { view.current = { z: 1, x: 0, y: 0 }; schedule() } }))
  useEffect(() => {
    const c = canvas.current!
    const wheel = (e: WheelEvent) => { e.preventDefault(); const r = c.getBoundingClientRect(); zoomAt(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), { x: e.clientX - r.left, y: e.clientY - r.top }) }
    c.addEventListener('wheel', wheel, { passive: false })
    return () => c.removeEventListener('wheel', wheel)
  }, [])

  const at = (e: React.PointerEvent): Point => { const r = canvas.current!.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top } }

  function down(e: React.PointerEvent) {
    const pt = at(e), g = metrics()
    canvas.current!.setPointerCapture(e.pointerId)
    pointers.current.set(e.pointerId, pt)
    if (pointers.current.size === 2) {
      if (action.current?.kind === 'paint') { editor.strokeEnd('Brush'); editor.undo() } // a pinch, not a stroke
      if (action.current?.kind === 'lasso') p.onLasso([], false)
      action.current = { kind: 'pinch', start: pt }
      return
    }
    if (pointers.current.size > 2 || v.busy) return
    if (e.button === 1 || e.altKey) { action.current = { kind: 'pan', start: pt }; return }
    if (p.compare === 'slider' && p.tool !== 'crop' && Math.abs(pt.x - (g.ox + divider.current * g.cw * g.k)) < 26) { action.current = { kind: 'divider', start: pt }; return }
    const s = toSource(g, pt)
    if (p.tool === 'erase' || p.tool === 'restore' || p.tool === 'magic') {
      hover.current = pt
      const target = p.tool === 'restore' || (p.tool === 'magic' && p.brush.magicRestores) ? 255 : 0
      editor.strokeStart(s.x, s.y, { target, radius: p.brush.size / 2, hardness: p.brush.hardness / 100, opacity: p.brush.opacity / 100 }, p.tool === 'magic' ? p.brush.tolerance : null)
      action.current = { kind: 'paint', start: pt }
    } else if (p.tool === 'lasso') { p.onLasso([s], false); action.current = { kind: 'lasso', start: pt } }
    else if (p.tool === 'subjects') action.current = { kind: 'tap', start: pt }
    else if (p.tool === 'crop' && p.crop) {
      const u = toContent(g, pt), r = p.crop, t = 24 / g.k
      const l = Math.abs(u.x - r.x) < t, R = Math.abs(u.x - r.x - r.w) < t, T = Math.abs(u.y - r.y) < t, B = Math.abs(u.y - r.y - r.h) < t
      const inY = u.y > r.y - t && u.y < r.y + r.h + t, inX = u.x > r.x - t && u.x < r.x + r.w + t
      const h = (inX && T ? 'n' : inX && B ? 's' : '') + (inY && l ? 'w' : inY && R ? 'e' : '')
      action.current = { kind: h || (inX && inY) ? 'crop' : 'pan', start: h || (inX && inY) ? u : pt, handle: h || 'move', rect: r }
    } else if (p.tool === 'move' && showComposed) action.current = { kind: 'move', start: pt, sub: { dx: v.state.subject.dx, dy: v.state.subject.dy } }
    else action.current = { kind: 'pan', start: pt }
  }
  function move(e: React.PointerEvent) {
    const pt = at(e), a = action.current, prev = pointers.current.get(e.pointerId)
    hover.current = e.pointerType === 'touch' && a?.kind !== 'paint' ? null : pt
    if (!prev || !a) { schedule(); return }
    if (a.kind === 'pinch') {
      const other = [...pointers.current.entries()].find(([id]) => id !== e.pointerId)?.[1]
      if (other) {
        const d0 = Math.hypot(prev.x - other.x, prev.y - other.y), d1 = Math.hypot(pt.x - other.x, pt.y - other.y)
        view.current.x += (pt.x - prev.x) / 2; view.current.y += (pt.y - prev.y) / 2
        if (d0 > 4) zoomAt(d1 / d0, { x: (pt.x + other.x) / 2, y: (pt.y + other.y) / 2 })
      }
    }
    pointers.current.set(e.pointerId, pt)
    const g = metrics()
    if (a.kind === 'pan') { view.current.x += pt.x - prev.x; view.current.y += pt.y - prev.y }
    else if (a.kind === 'divider') divider.current = Math.min(1, Math.max(0, (pt.x - g.ox) / (g.cw * g.k)))
    else if (a.kind === 'paint') {
      const r = canvas.current!.getBoundingClientRect(), ev = e.nativeEvent.getCoalescedEvents?.() ?? []
      for (const q of ev.length ? ev : [e.nativeEvent]) { const s = toSource(g, { x: q.clientX - r.left, y: q.clientY - r.top }); editor.strokeTo(s.x, s.y) }
    } else if (a.kind === 'lasso') p.onLasso([...props.current.lasso, toSource(g, pt)], false)
    else if (a.kind === 'move') editor.live({ subject: { ...v.state.subject, dx: a.sub!.dx + (pt.x - a.start.x) / (g.cw * g.k), dy: a.sub!.dy + (pt.y - a.start.y) / (g.ch * g.k) } })
    else if (a.kind === 'crop') p.onCrop(dragCrop(a.rect!, a.handle!, a.start, toContent(g, pt), g.cw, g.ch, p.aspect))
    schedule()
  }
  function up(e: React.PointerEvent) {
    const a = action.current, pt = at(e)
    pointers.current.delete(e.pointerId)
    if (a?.kind === 'pinch') { if (!pointers.current.size) action.current = null; return }
    action.current = null
    if (a?.kind === 'paint') editor.strokeEnd(p.tool === 'erase' ? 'Erase' : p.tool === 'restore' ? 'Restore' : 'Magic brush')
    if (a?.kind === 'lasso') p.onLasso(p.lasso.length > 5 ? p.lasso : [], true)
    if (a?.kind === 'move') editor.commit('Move subject')
    if (a?.kind === 'tap' && Math.hypot(pt.x - a.start.x, pt.y - a.start.y) < 12) {
      const s = toSource(metrics(), pt)
      if (s.x >= 0 && s.y >= 0 && s.x < v.w && s.y < v.h) p.onSubject(editor.subjectAt(s.x, s.y))
    }
    if (e.pointerType === 'touch') hover.current = null
    schedule()
  }

  return (
    <canvas ref={canvas} className="stage-canvas" tabIndex={0} role="img"
      aria-label={`${v.name}, ${v.w} by ${v.h} pixels${v.hasMask ? ', background removed' : ''}. Plus and minus zoom, arrow keys pan.`}
      style={{ cursor: ['erase', 'restore', 'magic'].includes(p.tool) ? 'none' : p.tool === 'lasso' ? 'crosshair' : p.tool === 'subjects' ? 'pointer' : 'grab' }}
      onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onPointerLeave={() => { hover.current = null; schedule() }}
      onKeyDown={(e) => {
        const step = 40
        if (e.key === '+' || e.key === '=') zoomAt(1.25); else if (e.key === '-') zoomAt(0.8)
        else if (e.key === 'ArrowLeft') view.current.x += step; else if (e.key === 'ArrowRight') view.current.x -= step
        else if (e.key === 'ArrowUp') view.current.y += step; else if (e.key === 'ArrowDown') view.current.y -= step
        else return
        e.preventDefault(); schedule()
      }} />
  )
}

function label(x: CanvasRenderingContext2D, t: string, px: number, py: number) {
  x.font = '600 12px "Inter Variable", sans-serif'
  const w = x.measureText(t).width + 16
  x.fillStyle = 'rgba(10,10,15,.72)'; x.beginPath(); x.roundRect(px, py, w, 24, 7); x.fill()
  x.fillStyle = '#fff'; x.textBaseline = 'middle'; x.fillText(t, px + 8, py + 12.5)
}

function dragCrop(r: Rect, h: string, a: Point, b: Point, W: number, H: number, aspect: number | null): Rect {
  const dx = b.x - a.x, dy = b.y - a.y, min = Math.min(16, W, H)
  if (h === 'move') return { ...r, x: Math.min(W - r.w, Math.max(0, r.x + dx)), y: Math.min(H - r.h, Math.max(0, r.y + dy)) }
  let l = r.x, t = r.y, R = r.x + r.w, B = r.y + r.h
  if (h.includes('w')) l = Math.max(0, Math.min(R - min, l + dx))
  if (h.includes('e')) R = Math.min(W, Math.max(l + min, R + dx))
  if (h.includes('n')) t = Math.max(0, Math.min(B - min, t + dy))
  if (h.includes('s')) B = Math.min(H, Math.max(t + min, B + dy))
  let w = R - l, hh = B - t
  if (aspect) {
    if (h === 'n' || h === 's') w = hh * aspect; else hh = w / aspect
    const maxW = h.includes('w') ? R : W - l, maxH = h.includes('n') ? B : H - t
    const k = Math.min(1, maxW / w, maxH / hh)
    w *= k; hh *= k
    if (h.includes('w')) l = R - w
    if (h.includes('n')) t = B - hh
  }
  return { x: l, y: t, w, h: hh }
}
