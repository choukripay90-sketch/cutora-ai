import { useEffect, useRef, useState, type ReactNode } from 'react'
import { LIMITS, bytes, isMobile, mp } from '../lib/device'
import { editor, needsCompose } from '../lib/editor'
import { PRESETS, isNeutral, scaleParams } from '../lib/enhance'
import { layoutOf, orientedSize } from '../lib/render'
import { settings, useStore } from '../lib/settings'
import { CANVASES, SIZES, baseSize, sizeFor, type SizeId } from '../lib/sizes'
import { noBg, noEnhance, noMask, type BgType, type DocState, type EnhanceParams, type Kernel, type MaskParams, type Rect, type RemovalMode, type Rotation } from '../lib/types'
import { ACCEPT } from '../lib/decode'
import { ExportDialog } from '../ui/ExportDialog'
import { Intake } from '../ui/Intake'
import { ColorField, Icon, IconButton, Logo, NumberField, Progress, Segmented, Slider, Toggle, go, type IconName } from '../ui/kit'
import { Stage, applyM, invertM, matrixOf, type Backdrop, type BrushSettings, type Compare, type Point, type StageHandle, type Tool } from '../ui/Stage'

type Panel = 'cutout' | 'brush' | 'select' | 'adjust' | 'crop' | 'backdrop' | 'print' | 'size'
const PANELS: { id: Panel; name: string; icon: IconName }[] = [
  { id: 'cutout', name: 'Cutout', icon: 'cutout' }, { id: 'brush', name: 'Brush', icon: 'brush' }, { id: 'select', name: 'Select', icon: 'select' },
  { id: 'backdrop', name: 'Background', icon: 'backdrop' }, { id: 'adjust', name: 'Enhance', icon: 'adjust' }, { id: 'crop', name: 'Crop', icon: 'crop' },
  { id: 'size', name: 'Resize', icon: 'size' }, { id: 'print', name: 'Print', icon: 'print' },
]
export const MODES: { id: RemovalMode; name: string; title: string }[] = [
  { id: 'auto', name: 'Automatic', title: 'Finds the main subject' }, { id: 'portrait', name: 'Portrait', title: 'Wider edge search for hair and clothing' },
  { id: 'product', name: 'Product', title: 'Tight, crisp edges' }, { id: 'artwork', name: 'Artwork', title: 'Logos, text and illustrations on a flat colour' },
  { id: 'multi', name: 'Multiple', title: 'Then choose which subjects to keep' }, { id: 'precision', name: 'Precision', title: 'Finest edges. Uses the larger model where the device can run it' },
]

export function Studio({ panel: first }: { panel?: Panel }) {
  const v = useStore(editor)
  if (!v.w && !v.busy) return (
    <main className="page narrow"><h1>Editing studio</h1><p className="lead">Open an image to erase, restore, crop, change its background or prepare it for print.</p>
      {v.notice && <p className="callout bad" role="alert"><b>{v.notice.text}</b> {v.notice.hint}</p>}
      <Intake to={first ?? 'cutout'} auto={false} /></main>
  )
  return <Workspace first={first ?? 'cutout'} />
}

function Workspace({ first }: { first: Panel }) {
  const v = useStore(editor), s = v.state
  const [panel, setPanel] = useState<Panel>(first)
  const [sheet, setSheet] = useState(true)
  const [tool, setTool] = useState<Tool>('pan')
  const [brush, setBrush] = useState<BrushSettings>({ size: 40, hardness: 75, opacity: 100, tolerance: 30, magicRestores: false })
  const [compare, setCompare] = useState<Compare>('off')
  const [hold, setHold] = useState(false), [maskView, setMaskView] = useState(false)
  const [backdrop, setBackdrop] = useState<Backdrop>('checker'), [custom, setCustom] = useState('#1f6f54')
  const [crop, setCrop] = useState<Rect | null>(null), [aspect, setAspect] = useState('free')
  const [lasso, setLasso] = useState<Point[]>([]), [selected, setSelected] = useState(new Set<number>())
  const [sizeId, setSizeId] = useState<SizeId>('original'), [customSize, setCustomSize] = useState({ w: 0, h: 0 })
  const [exporting, setExporting] = useState(false)
  const stage = useRef<StageHandle>(null), root = useRef<HTMLDivElement>(null)

  useEffect(() => { if (v.w) setBrush((b) => ({ ...b, size: Math.max(4, Math.round(Math.max(v.w, v.h) / 25)) })); setLasso([]); setSelected(new Set()); setSizeId('original') }, [v.id])
  useEffect(() => { setSelected(new Set()) }, [v.tick])
  useEffect(() => { choose(first) }, [first, v.id])

  const whole: Rect = { x: 0, y: 0, w: v.w, h: v.h }
  function choose(id: Panel) {
    setPanel(id); setSheet(true); setLasso([])
    if (id !== 'brush') setMaskView(false)
    if (id === 'crop') {
      const m = matrixOf(editor.get().state, whole), c = editor.get().state.crop
      const a = applyM(m, { x: c.x, y: c.y }), b = applyM(m, { x: c.x + c.w, y: c.y + c.h })
      setCrop({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) }); setCompare('off')
    }
    setTool(id === 'brush' ? 'erase' : id === 'select' ? 'lasso' : id === 'crop' ? 'crop' : id === 'backdrop' || id === 'print' ? 'move' : 'pan')
  }
  function applyCrop() {
    if (!crop) return
    const m = matrixOf(s, whole), a = invertM(m, { x: crop.x, y: crop.y }), b = invertM(m, { x: crop.x + crop.w, y: crop.y + crop.h })
    const x = Math.max(0, Math.round(Math.min(a.x, b.x))), y = Math.max(0, Math.round(Math.min(a.y, b.y)))
    editor.commit('Crop', { crop: { x, y, w: Math.max(1, Math.min(v.w - x, Math.round(Math.abs(a.x - b.x)))), h: Math.max(1, Math.min(v.h - y, Math.round(Math.abs(a.y - b.y)))) } })
    choose('cutout')
  }

  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement
      if (exporting || (el.matches('input:not([type=range]),textarea,select') && !el.matches('[type=checkbox]'))) return
      const c = e.ctrlKey || e.metaKey
      if (c && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? editor.redo() : editor.undo() }
      else if (c && e.key.toLowerCase() === 'y') { e.preventDefault(); editor.redo() }
      else if (c && e.key.toLowerCase() === 's') { e.preventDefault(); void editor.save() }
      else if (c) return
      else if (e.key === 'e') { choose('brush'); setTool('erase') } else if (e.key === 'r') { choose('brush'); setTool('restore') } else if (e.key === 'm') { choose('brush'); setTool('magic') }
      else if (e.key === 'h') setTool('pan')
      else if (e.key === '[') setBrush((b) => ({ ...b, size: Math.max(1, Math.round(b.size / 1.2)) })); else if (e.key === ']') setBrush((b) => ({ ...b, size: Math.min(2000, Math.round(b.size * 1.2) + 1) }))
      else if (e.key === 'Escape') { setLasso([]); setSelected(new Set()) }
    }
    addEventListener('keydown', key)
    return () => removeEventListener('keydown', key)
  }, [exporting, v.w])

  const out = sizeId === 'custom' ? customSize : sizeFor(s, sizeId)
  const ratios: Record<string, number | null> = { free: null, original: v.w && (s.rot % 180 ? v.h / v.w : v.w / v.h), '1:1': 1, '4:5': 0.8, '3:4': 0.75, '16:9': 16 / 9, '9:16': 9 / 16 }

  let body: ReactNode = null
  if (panel === 'cutout') body = <CutoutPanel />
  else if (panel === 'brush') body = <>
    <Segmented label="Brush" value={tool as string} onChange={(t) => setTool(t as Tool)} options={[{ id: 'erase', name: 'Erase' }, { id: 'restore', name: 'Restore' }, { id: 'magic', name: 'Magic' }, { id: 'pan', name: 'Move view' }]} />
    {tool === 'magic' && <><p className="hint">Start on a colour. Only similar pixels under the brush change, so nearby detail stays.</p>
      <Segmented label="Magic brush action" value={brush.magicRestores ? 'r' : 'e'} onChange={(x) => setBrush({ ...brush, magicRestores: x === 'r' })} options={[{ id: 'e', name: 'Erases' }, { id: 'r', name: 'Restores' }]} />
      <Slider label="Colour tolerance" value={brush.tolerance} min={0} max={100} onChange={(tolerance) => setBrush({ ...brush, tolerance })} /></>}
    <Slider label="Size" value={brush.size} min={1} max={Math.max(60, Math.round(Math.max(v.w, v.h) / 4))} unit=" px" onChange={(size) => setBrush({ ...brush, size })} />
    <Slider label="Hardness" value={brush.hardness} min={0} max={100} unit="%" onChange={(hardness) => setBrush({ ...brush, hardness })} />
    <Slider label="Opacity" value={brush.opacity} min={5} max={100} unit="%" onChange={(opacity) => setBrush({ ...brush, opacity })} />
    <Toggle label="Show mask only" note="White is kept, black is transparent" checked={maskView} onChange={setMaskView} />
    <p className="hint">{isMobile ? 'Pinch with two fingers to zoom and move.' : 'Scroll to zoom, hold Alt to move, [ and ] change size.'}</p>
  </>
  else if (panel === 'select') {
    const items = v.hasMask ? editor.subjects().items : []
    body = <>
      <Segmented label="Selection" value={tool as string} onChange={(t) => { setTool(t as Tool); setLasso([]) }} options={[{ id: 'lasso', name: 'Draw area' }, { id: 'subjects', name: 'Pick subjects' }, { id: 'pan', name: 'Move view' }]} />
      {tool !== 'subjects' ? <>
        <p className="hint">{lasso.length ? 'Choose what to do with this area.' : 'Draw a loop around part of the image.'}</p>
        <div className="stack">
          <button className="btn" disabled={!lasso.length || !!v.busy} onClick={() => { void editor.detectIn(lasso); setLasso([]) }}><Icon name="wand" />Find subject inside with AI</button>
          <button className="btn" disabled={!lasso.length} onClick={() => { editor.fillArea(lasso, 0); setLasso([]) }}>Remove selected area</button>
          <button className="btn" disabled={!lasso.length} onClick={() => { editor.fillArea(lasso, 255); setLasso([]) }}>Restore selected area</button>
        </div>
      </> : !v.hasMask ? <p className="hint">Remove the background first. Separate subjects then appear here.</p> : <>
        <p className="hint">{items.length < 2 ? 'Only one connected subject was found. Subjects that touch count as one; use Draw area to separate them.' : `${items.length} separate subjects found. Tap them on the image or here.`}</p>
        <div className="chips">{items.slice(0, 24).map((it, i) => <button key={it.id} aria-pressed={selected.has(it.id)} className={selected.has(it.id) ? 'on' : ''} onClick={() => pick(it.id)}>Subject {i + 1}</button>)}</div>
        <div className="stack">
          <button className="btn" disabled={!selected.size} onClick={() => editor.applySubjects(selected, true)}>Keep only selected</button>
          <button className="btn" disabled={!selected.size} onClick={() => editor.applySubjects(selected, false)}>Remove selected</button>
        </div>
      </>}
    </>
  } else if (panel === 'adjust') body = <EnhancePanel />
  else if (panel === 'crop') body = <>
    <Segmented wrap label="Aspect ratio" value={aspect} onChange={(a) => {
      setAspect(a)
      const r = ratios[a]
      if (r) { const o = s.rot % 180 ? { w: v.h, h: v.w } : { w: v.w, h: v.h }, w = Math.min(o.w, o.h * r), h = w / r; setCrop({ x: (o.w - w) / 2, y: (o.h - h) / 2, w, h }) }
    }} options={Object.keys(ratios).map((id) => ({ id, name: id === 'free' ? 'Free' : id === 'original' ? 'Original' : id }))} />
    {crop && <p className="hint">{Math.round(crop.w)} × {Math.round(crop.h)} px</p>}
    <div className="row"><button className="btn primary" onClick={applyCrop}>Apply crop</button><button className="btn" onClick={() => { editor.commit('Clear crop', { crop: whole }); setCrop(s.rot % 180 ? { x: 0, y: 0, w: v.h, h: v.w } : whole) }}>Clear</button></div>
    <div className="row icons">
      <button className="btn" onClick={() => { editor.commit('Rotate', { rot: ((s.rot + 90) % 360) as Rotation }); setTimeout(() => choose('crop')) }}><Icon name="rotate" />Rotate</button>
      <button className="btn" onClick={() => { editor.commit('Flip', s.rot % 180 ? { flipH: !s.flipH } : { flipH: !s.flipH }); setTimeout(() => choose('crop')) }}><Icon name="flipH" />Mirror</button>
      <button className="btn" onClick={() => { editor.commit('Flip', { flipV: !s.flipV }); setTimeout(() => choose('crop')) }}><Icon name="flipV" />Upside down</button>
    </div>
    <button className="btn" onClick={() => { editor.trim(); setTimeout(() => choose('crop')) }}>Trim to visible artwork</button>
  </>
  else if (panel === 'backdrop') body = <BackdropPanel />
  else if (panel === 'print') body = <PrintPanel backdrop={backdrop} setBackdrop={setBackdrop} />
  else body = <SizePanel id={sizeId} setId={setSizeId} custom={customSize} setCustom={setCustomSize} out={out} />

  function pick(id: number) { if (!id) return; const n = new Set(selected); n.has(id) ? n.delete(id) : n.add(id); setSelected(n) }
  const compareTo = (c: Compare) => setCompare(compare === c ? 'off' : c)

  return (
    <div className="studio" ref={root}>
      <header className="studio-top">
        <button className="brand" aria-label="Home" onClick={() => go('')}><Logo size={28} /></button>
        <input className="project-name" aria-label="Project name" defaultValue={v.name} key={v.id + v.name} onBlur={(e) => e.target.value !== v.name && editor.rename(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <small className="save-state" role="status">{v.saved === 'saved' ? 'Saved on this device' : v.saved === 'saving' ? 'Saving' : ''}</small>
        <IconButton icon="undo" label="Undo" disabled={!v.canUndo} onClick={() => editor.undo()} />
        <IconButton icon="redo" label="Redo" disabled={!v.canRedo} onClick={() => editor.redo()} />
        <button className="btn primary" disabled={!v.w || !!v.busy} onClick={() => { editor.commit('Adjust'); setExporting(true) }}><Icon name="download" /><span>Export</span></button>
      </header>

      <nav className="tools" aria-label="Editing tools">
        {PANELS.map((p) => <button key={p.id} className={panel === p.id ? 'on' : ''} aria-pressed={panel === p.id} onClick={() => (panel === p.id && isMobile ? setSheet(!sheet) : choose(p.id))}><Icon name={p.icon} /><span>{p.name}</span></button>)}
      </nav>

      <section className="stage" aria-label="Canvas">
        {v.w > 0 && <Stage ref={stage} tool={tool} brush={brush} compare={compare} holdOriginal={hold} maskView={maskView} backdrop={backdrop} backdropColor={custom}
          crop={crop} aspect={ratios[aspect]} onCrop={setCrop} lasso={lasso} onLasso={(p) => setLasso(p)} selected={selected} onSubject={pick}
          safeArea={panel === 'print' && s.canvas.mode === 'fixed' ? Math.max(s.canvas.margin, 0.5) : null} />}
        <div className="stage-bar">
          <button className="icon-btn" aria-label="Hold to see original" title="Hold to see original" onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setHold(true) }} onPointerUp={() => setHold(false)} onPointerCancel={() => setHold(false)}
            onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && setHold(true)} onKeyUp={() => setHold(false)} onBlur={() => setHold(false)} onContextMenu={(e) => e.preventDefault()}><Icon name="eye" /></button>
          <IconButton icon="split" label="Compare with slider" active={compare === 'slider'} onClick={() => compareTo('slider')} />
          <IconButton icon="side" label="Compare side by side" active={compare === 'side'} onClick={() => compareTo('side')} />
          <IconButton icon="mask" label="Show mask only" active={maskView} onClick={() => setMaskView(!maskView)} />
          <i />
          <IconButton icon="minus" label="Zoom out" onClick={() => stage.current?.zoom(0.8)} />
          <IconButton icon="fit" label="Fit to screen" onClick={() => stage.current?.fit()} />
          <IconButton icon="plus" label="Zoom in" onClick={() => stage.current?.zoom(1.25)} />
          {document.fullscreenEnabled && <IconButton icon="full" label="Fullscreen" onClick={() => (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen())} />}
        </div>
        <div className="backdrops" role="group" aria-label="Preview backdrop, not exported">
          {(['checker', 'white', 'gray', 'black'] as const).map((b) => <button key={b} className={'swatch ' + b + (backdrop === b ? ' on' : '')} aria-label={`Preview on ${b}`} title={`Preview on ${b}`} aria-pressed={backdrop === b} onClick={() => setBackdrop(b)} />)}
          <label className={'swatch' + (backdrop === 'custom' ? ' on' : '')} style={{ background: custom }} title="Preview on a custom colour"><input type="color" aria-label="Preview on a custom colour" value={custom} onClick={() => setBackdrop('custom')} onChange={(e) => { setCustom(e.target.value); setBackdrop('custom') }} /></label>
        </div>
        {v.busy && <Busy />}
        {v.notice && !v.busy && <div className={'notice ' + v.notice.kind} role={v.notice.kind === 'error' ? 'alert' : 'status'}><p><b>{v.notice.text}</b> {v.notice.hint}</p><IconButton icon="close" label="Dismiss" onClick={() => editor.set({ notice: null })} /></div>}
      </section>

      <aside className={'props' + (sheet ? '' : ' closed')} aria-label={PANELS.find((p) => p.id === panel)!.name}>
        <header><h2>{PANELS.find((p) => p.id === panel)!.name}</h2><IconButton icon={sheet ? 'down' : 'up'} label={sheet ? 'Collapse panel' : 'Expand panel'} onClick={() => setSheet(!sheet)} /></header>
        <div className="props-body" key={panel}>{body}</div>
      </aside>
      {exporting && <ExportDialog size={out.w ? out : baseSize(s)} onClose={() => setExporting(false)} />}
    </div>
  )
}

function Busy() {
  const v = useStore(editor), b = v.busy!
  const big = (b.total ?? 0) > 40 * 1048576
  return (
    <div className="busy" role="status" aria-live="polite"><div>
      <b>{b.label}</b>
      {b.total ? <span>{bytes(b.loaded ?? 0)} of {bytes(b.total)}. Downloaded once, then kept on this device.</span> : <span>On this device. Nothing is uploaded.</span>}
      <Progress label={b.label} value={b.total ? b.loaded : undefined} max={b.total} />
      <div className="row">
        {v.w > 0 && <button className="btn" onClick={() => editor.cancel()}>Cancel</button>}
        {big && <button className="btn" onClick={() => { const m = v.mode === 'precision' ? 'auto' : v.mode; editor.cancel(); settings.set({ quality: 'fast' }); setTimeout(() => void editor.remove(m), 50) }}>Use the smaller model</button>}
      </div>
    </div></div>
  )
}

/* ------------------------------------------------ panels */

const maskSlider = (k: keyof MaskParams, label: string, min: number, max: number, unit = '') => ({ k, label, min, max, unit })
function CutoutPanel() {
  const v = useStore(editor), s = v.state
  const [mode, setMode] = useState<RemovalMode>(v.mode)
  useEffect(() => setMode(v.mode), [v.mode])
  const set = (k: keyof MaskParams) => (x: number) => editor.live({ mask: { ...s.mask, [k]: x } })
  const info = MODES.find((m) => m.id === mode)!
  return <>
    <Segmented wrap label="Removal mode" value={mode} onChange={setMode} options={MODES} />
    <p className="hint">{info.title}.</p>
    <button className="btn primary" disabled={!!v.busy} onClick={() => void editor.remove(mode)}><Icon name="cutout" />{v.hasMask ? 'Run again' : 'Remove background'}</button>
    {v.hasAlpha && !v.hasMask && <p className="hint">This image already has transparency. It is kept as it is unless you run removal.</p>}
    {v.engine && <p className="hint">Last run: {v.engine}</p>}
    {v.enclosed > 0 && v.mode === 'artwork' && <button className="btn" onClick={() => void editor.remove('artwork', true)}>Also clear {v.enclosed} enclosed area{v.enclosed > 1 ? 's' : ''}</button>}
    <Toggle label="Original Integrity" note="Only transparency changes. Kept pixels stay identical to your file." checked={s.integrity} onChange={(x) => editor.setIntegrity(x)} />
    {v.hasMask && <>
      <h3>Edges</h3>
      <button className="btn" disabled={!!v.busy} onClick={() => void editor.refineEdges()}>Refine edges</button>
      {[maskSlider('strength', 'Removal strength', -100, 100), maskSlider('smooth', 'Smooth', 0, 20, ' px'), maskSlider('feather', 'Feather', 0, 50, ' px'), maskSlider('expand', 'Contract / expand', -20, 20, ' px')].map((x) =>
        <Slider key={x.k} label={x.label} value={s.mask[x.k]} min={x.min} max={x.max} unit={x.unit} onChange={set(x.k)} onCommit={() => editor.commit(x.label)} />)}
      <Slider label="Remove edge colour" value={s.mask.decontaminate} min={0} max={100} unit="%" disabled={s.integrity} onChange={set('decontaminate')} onCommit={() => editor.commit('Edge colour')} />
      <p className="hint">{s.integrity ? 'Turn off Original Integrity to remove colour fringes.' : 'Recolours semi-transparent edge pixels to remove a white or dark fringe.'}</p>
      <div className="row"><button className="btn" onClick={() => editor.commit('Reset edges', { mask: { ...noMask } })}>Reset edges</button><button className="btn" onClick={() => editor.reset()}>Start over</button></div>
    </>}
  </>
}

const ENH: { k: keyof EnhanceParams; label: string; min: number }[] = [
  { k: 'brightness', label: 'Brightness', min: -100 }, { k: 'contrast', label: 'Contrast', min: -100 }, { k: 'saturation', label: 'Colour', min: -100 }, { k: 'whiteBalance', label: 'Auto white balance', min: 0 },
  { k: 'warmth', label: 'Warmth', min: -100 }, { k: 'tint', label: 'Tint', min: -100 }, { k: 'sharpen', label: 'Sharpen', min: 0 }, { k: 'detail', label: 'Detail', min: 0 }, { k: 'denoise', label: 'Reduce noise', min: 0 }, { k: 'dejpeg', label: 'Reduce JPEG blocks', min: 0 },
]
function EnhancePanel() {
  const v = useStore(editor), s = v.state
  const [preset, setPreset] = useState(''), [amount, setAmount] = useState(100)
  if (s.integrity) return <><p className="hint">Original Integrity is on, so colours and detail are left exactly as they are.</p><button className="btn" onClick={() => editor.setIntegrity(false)}>Turn off to enhance</button></>
  const use = (id: string, k: number) => { const p = PRESETS.find((x) => x.id === id); if (p) editor.live({ enhance: scaleParams(p.params, k / 100) }) }
  return <>
    <Segmented wrap label="Enhancement preset" value={preset} onChange={(id) => { setPreset(id); setAmount(100); use(id, 100); editor.commit('Enhance') }} options={PRESETS.map((p) => ({ id: p.id, name: p.name, title: p.note }))} />
    {preset && <Slider label="Intensity" value={amount} min={0} max={200} unit="%" onChange={(x) => { setAmount(x); use(preset, x) }} onCommit={() => editor.commit('Intensity')} />}
    {ENH.map((e) => <Slider key={e.k} label={e.label} value={s.enhance[e.k]} min={e.min} max={100} onChange={(x) => editor.live({ enhance: { ...s.enhance, [e.k]: x } })} onCommit={() => editor.commit(e.label)} />)}
    {s.enhance.dejpeg > 0 && editor.previewScale < 1 && <p className="hint">JPEG block reduction is applied to the full-size export and is not visible in this reduced preview.</p>}
    <button className="btn" disabled={isNeutral(s.enhance)} onClick={() => { setPreset(''); editor.commit('Reset enhance', { enhance: { ...noEnhance } }) }}>Reset</button>
    <p className="hint">These are classic adjustments. They never generate faces, text or detail.</p>
  </>
}

const SCENES: { id: BgType; name: string; color: string; color2: string }[] = [
  { id: 'transparent', name: 'None', color: '#ffffff', color2: '#c4b5fd' }, { id: 'solid', name: 'Colour', color: '#ffffff', color2: '#c4b5fd' }, { id: 'gradient', name: 'Gradient', color: '#f4f1ff', color2: '#8b5cf6' },
  { id: 'studio', name: 'Studio', color: '#e8e6e1', color2: '#ffffff' }, { id: 'minimal', name: 'Tabletop', color: '#ece7df', color2: '#c9b8a3' }, { id: 'product', name: 'Plinth', color: '#d9dde3', color2: '#f4f5f7' }, { id: 'abstract', name: 'Abstract', color: '#1b1730', color2: '#8b5cf6' },
]
function BackdropPanel() {
  const v = useStore(editor), s = v.state, bg = s.bg, file = useRef<HTMLInputElement>(null)
  const live = (p: Partial<typeof bg>) => editor.live({ bg: { ...bg, ...p } })
  const done = () => editor.commit('Background')
  const sub = (p: Partial<DocState['subject']>) => editor.live({ subject: { ...s.subject, ...p } })
  const sh = (p: Partial<DocState['shadow']>) => editor.live({ shadow: { ...s.shadow, ...p } })
  return <>
    {!v.hasMask && !v.hasAlpha && <p className="callout">Remove the background first, or the new one stays hidden behind your image.</p>}
    <div className="scene-grid" role="group" aria-label="Background type">
      {SCENES.map((x) => <button key={x.id} className={bg.type === x.id ? 'on' : ''} aria-pressed={bg.type === x.id} onClick={() => editor.commit('Background', { bg: { ...noBg, type: x.id, color: x.color, color2: x.color2 } })}><i className={'scene ' + x.id} />{x.name}</button>)}
      <button className={bg.type === 'photo' ? 'on' : ''} aria-pressed={bg.type === 'photo'} onClick={() => (v.hasPhoto && bg.type !== 'photo' ? editor.commit('Background', { bg: { ...noBg, type: 'photo' } }) : file.current?.click())}><i className="scene photo" />{bg.type === 'photo' ? 'Change photo' : 'Your photo'}</button>
    </div>
    <input ref={file} type="file" accept={ACCEPT} hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void editor.setPhoto(f); e.target.value = '' }} />
    {!['transparent', 'photo'].includes(bg.type) && <ColorField label={bg.type === 'solid' ? 'Colour' : 'Main colour'} value={bg.color} onChange={(color) => live({ color })} onCommit={done} />}
    {['gradient', 'minimal', 'product', 'abstract'].includes(bg.type) && <ColorField label="Second colour" value={bg.color2} onChange={(color2) => live({ color2 })} onCommit={done} />}
    {bg.type === 'gradient' && <Slider label="Angle" value={bg.angle} min={0} max={360} unit="°" onChange={(angle) => live({ angle })} onCommit={done} />}
    {bg.type === 'photo' && <><Slider label="Photo zoom" value={bg.zoom} min={100} max={300} unit="%" onChange={(zoom) => live({ zoom })} onCommit={done} /><Slider label="Photo left / right" value={bg.x} min={-100} max={100} onChange={(x) => live({ x })} onCommit={done} /><Slider label="Photo up / down" value={bg.y} min={-100} max={100} onChange={(y) => live({ y })} onCommit={done} /></>}
    {bg.type !== 'transparent' && <>
      {!['solid', 'gradient'].includes(bg.type) && <Slider label={bg.type === 'photo' ? 'Blur' : 'Softness'} value={bg.blur} min={0} max={100} onChange={(blur) => live({ blur })} onCommit={done} />}
      <Slider label="Brightness" value={bg.brightness} min={-100} max={100} onChange={(brightness) => live({ brightness })} onCommit={done} />
      <Slider label="Opacity" value={bg.opacity} min={0} max={100} unit="%" onChange={(opacity) => live({ opacity })} onCommit={done} />
    </>}
    <h3>Subject</h3>
    <Slider label="Scale" value={s.subject.scale} min={10} max={300} unit="%" onChange={(scale) => sub({ scale })} onCommit={() => editor.commit('Scale subject')} />
    <Slider label="Left / right" value={Math.round(s.subject.dx * 100)} min={-100} max={100} unit="%" onChange={(x) => sub({ dx: x / 100 })} onCommit={() => editor.commit('Move subject')} />
    <Slider label="Up / down" value={Math.round(s.subject.dy * 100)} min={-100} max={100} unit="%" onChange={(y) => sub({ dy: y / 100 })} onCommit={() => editor.commit('Move subject')} />
    <h3>Shadow</h3>
    <Slider label="Intensity" value={s.shadow.intensity} min={0} max={100} unit="%" onChange={(intensity) => sh({ intensity })} onCommit={() => editor.commit('Shadow')} />
    {s.shadow.intensity > 0 && <><Slider label="Softness" value={s.shadow.softness} min={0} max={100} onChange={(softness) => sh({ softness })} onCommit={() => editor.commit('Shadow')} /><Slider label="Distance" value={s.shadow.distance} min={0} max={100} onChange={(distance) => sh({ distance })} onCommit={() => editor.commit('Shadow')} /><Slider label="Direction" value={s.shadow.angle} min={0} max={360} unit="°" onChange={(angle) => sh({ angle })} onCommit={() => editor.commit('Shadow')} /></>}
    {needsCompose(s) && <button className="btn" onClick={() => editor.commit('Reset background', { bg: { ...noBg }, subject: { scale: 100, dx: 0, dy: 0 }, shadow: { ...s.shadow, intensity: 0 } })}>Reset</button>}
  </>
}

function PrintPanel({ backdrop, setBackdrop }: { backdrop: Backdrop; setBackdrop: (b: Backdrop) => void }) {
  const v = useStore(editor), s = v.state, c = s.canvas, on = c.mode === 'fixed'
  const l = layoutOf(s), o = orientedSize(s)
  const canvas = (p: Partial<typeof c>, label = 'Canvas') => editor.commit(label, { canvas: { ...c, mode: 'fixed', ...p } })
  // Aligning moves the artwork to the margin on that side.
  const align = (x: -1 | 0 | 1 | null, y: -1 | 0 | 1 | null) => {
    const m = (Math.min(l.canvasW, l.canvasH) * c.margin) / 100
    editor.commit('Align', { subject: { ...s.subject, dx: x === null ? s.subject.dx : (x * ((l.canvasW - l.subject.w) / 2 - m)) / l.canvasW, dy: y === null ? s.subject.dy : (y * ((l.canvasH - l.subject.h) / 2 - m)) / l.canvasH } })
  }
  return <>
    <div className="canvas-list" role="group" aria-label="Canvas presets">
      {CANVASES.map((x) => <button key={x.id} className={on && c.w === x.w && c.h === x.h ? 'on' : ''} onClick={() => canvas({ w: x.w, h: x.h, margin: x.margin })}><i style={{ aspectRatio: `${x.w}/${x.h}` }} /><b>{x.name}</b><small>{x.w} × {x.h}</small></button>)}
    </div>
    <p className="hint">Starting points only. Check your marketplace's current requirements.</p>
    <div className="pair"><NumberField label="Width" value={c.w} max={12000} unit="px" onChange={(w) => canvas({ w })} /><NumberField label="Height" value={c.h} max={12000} unit="px" onChange={(h) => canvas({ h })} /></div>
    {on && <>
      <Slider label="Margin" value={c.margin} min={0} max={30} unit="%" onChange={(margin) => editor.live({ canvas: { ...c, margin } })} onCommit={() => editor.commit('Margin')} />
      <Slider label="Artwork scale" value={s.subject.scale} min={10} max={200} unit="%" onChange={(scale) => editor.live({ subject: { ...s.subject, scale } })} onCommit={() => editor.commit('Artwork scale')} />
      <div className="row"><button className="btn" onClick={() => editor.trim()}>Trim empty edges</button><button className="btn" onClick={() => editor.commit('Fit and centre', { subject: { scale: 100, dx: 0, dy: 0 } })}>Fit and centre</button></div>
      <div className="align" role="group" aria-label="Align artwork">
        <button onClick={() => align(-1, null)}>Left</button><button onClick={() => align(0, null)}>Centre</button><button onClick={() => align(1, null)}>Right</button>
        <button onClick={() => align(null, -1)}>Top</button><button onClick={() => align(null, 0)}>Middle</button><button onClick={() => align(null, 1)}>Bottom</button>
      </div>
      <p className="hint">Artwork {o.w} × {o.h} px is placed at {l.subject.w} × {l.subject.h} px{l.artworkScale > 1.01 ? `, enlarged ${l.artworkScale.toFixed(1)}×. Fine detail may look soft in print` : ''}.</p>
    </>}
    <h3>Outline</h3>
    <Slider label="Thickness" value={s.outline.width} min={0} max={Math.max(60, Math.round(Math.max(l.canvasW, l.canvasH) / 40))} unit=" px" onChange={(width) => editor.live({ outline: { ...s.outline, width } })} onCommit={() => editor.commit('Outline')} />
    {s.outline.width > 0 && <ColorField label="Colour" value={s.outline.color} onChange={(color) => editor.live({ outline: { ...s.outline, color } })} onCommit={() => editor.commit('Outline colour')} />}
    <h3>Check on fabric</h3>
    <Segmented label="Preview on" value={backdrop === 'white' || backdrop === 'black' ? backdrop : 'checker'} onChange={(b) => setBackdrop(b as Backdrop)} options={[{ id: 'checker', name: 'Transparent' }, { id: 'white', name: 'Light' }, { id: 'black', name: 'Dark' }]} />
    {on && <button className="btn" onClick={() => editor.commit('Remove canvas', { canvas: { ...c, mode: 'auto' }, subject: { scale: 100, dx: 0, dy: 0 } })}>Remove canvas</button>}
  </>
}

const KERNELS: { id: Kernel; name: string }[] = [{ id: 'photo', name: 'Photography' }, { id: 'illustration', name: 'Illustration' }, { id: 'anime', name: 'Anime' }, { id: 'graphic', name: 'Graphic design' }, { id: 'text', name: 'Text and logos' }, { id: 'print', name: 'Print on demand' }]
function SizePanel({ id, setId, custom, setCustom, out }: { id: SizeId; setId: (s: SizeId) => void; custom: { w: number; h: number }; setCustom: (s: { w: number; h: number }) => void; out: { w: number; h: number } }) {
  const v = useStore(editor), s = v.state, b = baseSize(s)
  const own = (w: number, h: number) => { setCustom({ w: Math.max(1, Math.round(w)), h: Math.max(1, Math.round(h)) }); setId('custom') }
  return <>
    <div className="size-readout"><div><small>Now</small><b>{b.w} × {b.h}</b></div><Icon name="size" /><div><small>Export</small><b>{out.w} × {out.h}</b></div></div>
    <Segmented wrap label="Size" value={id} onChange={(x) => setId(x as SizeId)} options={SIZES} />
    <p className="hint">{['fhd', '2k', '4k', '8k'].includes(id) ? `${SIZES.find((x) => x.id === id)!.name} here means the longest side is ${SIZES.find((x) => x.id === id)!.long} px. Your proportions are kept and nothing is cropped.` : `${mp(out.w, out.h)}. Proportions are always kept.`}</p>
    {out.w * out.h > LIMITS.exportPixels && <p className="callout bad" role="alert">This is over the {LIMITS.exportPixels / 1e6} MP limit for this device.</p>}
    <div className="pair"><NumberField label="Width" value={out.w} max={20000} unit="px" onChange={(w) => own(w, (w * b.h) / b.w)} /><NumberField label="Height" value={out.h} max={20000} unit="px" onChange={(h) => own((h * b.w) / b.h, h)} /></div>
    <h3>Optimise for</h3>
    <Segmented wrap label="Resampling" value={s.kernel} onChange={(kernel) => editor.commit('Resize style', { kernel })} options={KERNELS} />
    <div className="callout"><p><b>Standard interpolation.</b> Larger exports are smoother, but no new detail is recovered. AI super-resolution is not installed in this version.</p></div>
  </>
}
