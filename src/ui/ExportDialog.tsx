import { useEffect, useRef, useState } from 'react'
import { safeName } from '../lib/codec'
import { LIMITS, bytes, isIOS, mp } from '../lib/device'
import { editor } from '../lib/editor'
import { layoutOf } from '../lib/render'
import { useStore } from '../lib/settings'
import { EXPORT_PRESETS, EXT, baseSize, type ExportPreset } from '../lib/sizes'
import { UserError, isAbort, type ExportFormat, type ExportResult } from '../lib/types'
import { ColorField, Dialog, Icon, NumberField, Progress, Segmented, Slider, Toggle, useBlobUrl } from './kit'

export function saveBlob(blob: Blob, name: string) {
  const a = document.createElement('a'), u = URL.createObjectURL(blob)
  a.href = u; a.download = name; document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(u), 60000)
}
const shareFile = (blob: Blob, name: string) => new File([blob], name, { type: blob.type })
export const canShare = (blob: Blob, name: string) => { try { return !!navigator.canShare?.({ files: [shareFile(blob, name)] }) } catch { return false } }

export function ExportDialog({ size, onClose }: { size: { w: number; h: number }; onClose: () => void }) {
  const v = useStore(editor), s = v.state, base = baseSize(s)
  const [name, setName] = useState(v.name + (v.hasMask ? '-cutout' : ''))
  const [preset, setPreset] = useState('original')
  const [format, setFormat] = useState<ExportFormat>('png')
  const [w, setW] = useState(size.w), [h, setH] = useState(size.h)
  const [locked, setLocked] = useState(true)
  const [quality, setQuality] = useState(92), [dpi, setDpi] = useState(0)
  const [matte, setMatte] = useState('#ffffff')
  const [keepExif, setKeepExif] = useState(false), [fast, setFast] = useState(false)
  const [busy, setBusy] = useState<{ stage: string; value: number } | null>(null)
  const [result, setResult] = useState<ExportResult | null>(null)
  const [error, setError] = useState<UserError | null>(null)
  const [note, setNote] = useState('')
  const ctl = useRef<AbortController | null>(null)
  const url = useBlobUrl(result?.blob)
  useEffect(() => () => ctl.current?.abort(), [])
  useEffect(() => { setResult(null); setNote('') }, [format, w, h, quality, dpi, matte, keepExif, fast])

  const usePreset = (p: ExportPreset) => {
    setPreset(p.id); setFormat(p.format); setQuality(p.quality); setDpi(p.dpi); setLocked(!p.square)
    if (p.square) { setW(p.square); setH(p.square) }
    else {
      const k = p.long ? (p.id === 'web' ? Math.min(1, p.long / Math.max(size.w, size.h)) : p.long / Math.max(size.w, size.h)) : 1
      setW(Math.round(size.w * k)); setH(Math.round(size.h * k))
    }
  }
  const ratio = size.w / size.h
  const setWidth = (x: number) => { setW(x); if (locked) setH(Math.max(1, Math.round(x / ratio))) }
  const setHeight = (x: number) => { setH(x); if (locked) setW(Math.max(1, Math.round(x * ratio))) }

  const scale = layoutOf(s).artworkScale * Math.min(w / base.w, h / base.h)
  const opaqueBg = s.bg.type !== 'transparent' && s.bg.opacity === 100
  const transparent = format !== 'jpeg' && !opaqueBg && (v.hasMask || v.hasAlpha)
  const file = `${safeName(name + '.png')}.${EXT[format]}`
  const tooBig = w * h > LIMITS.exportPixels

  async function run() {
    setError(null); setResult(null); setBusy({ stage: 'Starting', value: -1 })
    ctl.current = new AbortController()
    try {
      setResult(await editor.export({ format, width: w, height: h, quality, dpi: format === 'webp' ? 0 : dpi, matte, fastCompression: fast, exif: keepExif ? editor.exif : null }, (value, stage) => setBusy({ stage, value }), ctl.current.signal))
    } catch (e) { if (!isAbort(e)) setError(e instanceof UserError ? e : new UserError('The export did not finish.', String((e as Error).message))) } finally { setBusy(null) }
  }
  async function share() {
    try { await navigator.share({ files: [shareFile(result!.blob, file)] }); setNote('Handed to the share sheet.') } catch (e) { if (!isAbort(e)) setNote('Sharing is not available right now. Use Download instead.') }
  }
  async function copy() {
    try { await navigator.clipboard.write([new ClipboardItem({ 'image/png': result!.blob })]); setNote('Copied to the clipboard.') } catch { setNote('This browser did not allow copying. Use Download instead.') }
  }

  return (
    <Dialog title="Export" onClose={onClose} wide>
      <div className="export">
        <div className="export-form">
          <div className="preset-row" role="group" aria-label="Export presets">
            {EXPORT_PRESETS.map((p) => <button type="button" key={p.id} className={preset === p.id ? 'on' : ''} aria-pressed={preset === p.id} onClick={() => usePreset(p)}><b>{p.name}</b><small>{p.note}</small></button>)}
          </div>
          <label className="text-field"><span>File name</span><input value={name} maxLength={100} onChange={(e) => setName(e.target.value)} /></label>
          <Segmented label="Format" value={format} onChange={setFormat} options={[{ id: 'png', name: 'PNG, lossless' }, { id: 'jpeg', name: 'JPG' }, { id: 'webp', name: 'WebP' }]} />
          {format === 'jpeg' && !opaqueBg && <div className="callout"><p>JPG cannot store transparency. Clear areas will be filled with this colour.</p><ColorField label="Fill colour" value={matte} onChange={setMatte} /></div>}
          <div className="pair">
            <NumberField label="Width" value={w} max={20000} unit="px" onChange={setWidth} />
            <NumberField label="Height" value={h} max={20000} unit="px" onChange={setHeight} />
          </div>
          <Toggle label="Lock aspect ratio" note="When off, extra space is added. The image is never stretched." checked={locked} onChange={(x) => { setLocked(x); if (x) setH(Math.max(1, Math.round(w / ratio))) }} />
          {format !== 'png' && <Slider label="Quality" value={quality} min={40} max={100} onChange={setQuality} />}
          <details>
            <summary>Metadata and compression</summary>
            {format !== 'webp' ? <><NumberField label="Print resolution tag (0 = none)" value={dpi} min={0} max={1200} unit="DPI" onChange={setDpi} /><p className="hint">A DPI tag only tells printers the intended size. It adds no detail.</p></> : <p className="hint">DPI tags are not available for WebP.</p>}
            <Toggle label="Keep camera metadata" note={!v.hasExif ? 'Your original has none to keep.' : format === 'webp' ? 'Not available for WebP.' : 'May include date, camera and GPS location. Off removes all of it.'} checked={keepExif} disabled={!v.hasExif || format === 'webp'} onChange={setKeepExif} />
            {format === 'png' && <Toggle label="Faster compression" note="Quicker export, larger file. Still lossless." checked={fast} onChange={setFast} />}
          </details>
        </div>
        <aside className="export-summary">
          <dl>
            <div><dt>Output</dt><dd>{w} × {h} px</dd></div>
            <div><dt>Format</dt><dd>{format === 'png' ? 'PNG, lossless' : `${EXT[format].toUpperCase()}, quality ${quality}`}</dd></div>
            <div><dt>Transparency</dt><dd>{result ? (result.hasTransparency ? 'Yes, real alpha' : 'None') : transparent ? 'Yes, real alpha' : 'None'}</dd></div>
            <div><dt>Background</dt><dd>{s.bg.type === 'transparent' ? (format === 'jpeg' ? matte : 'Transparent') : s.bg.type}</dd></div>
            <div><dt>Scaling</dt><dd>{Math.abs(scale - 1) < 0.002 ? 'None, 1:1 pixels' : `${scale > 1 ? 'Enlarged' : 'Reduced'} to ${Math.round(scale * 100)}%`}</dd></div>
            <div><dt>File size</dt><dd>{result ? bytes(result.blob.size) : 'Shown when ready'}</dd></div>
          </dl>
          {scale > 1.002 && <p className="hint">Enlarging uses standard interpolation, not AI. It cannot recover missing detail.</p>}
          {tooBig && <p className="callout bad" role="alert">{mp(w, h)} is over this device's {LIMITS.exportPixels / 1e6} MP limit. Choose a smaller size.</p>}
          {error && <p className="callout bad" role="alert"><b>{error.message}</b> {error.hint}</p>}
          {url && result && <div className="export-preview"><img src={url} alt="Exported file" /></div>}
          <div aria-live="polite">
            {busy && <div className="export-busy"><span>{busy.stage}{busy.value >= 0 ? ` ${Math.round(busy.value * 100)}%` : ''}</span><Progress label={busy.stage} value={busy.value >= 0 ? busy.value : undefined} max={1} /></div>}
            {result && <p className="ok"><Icon name="check" size={18} /> File ready{result.validated === 'decoded' ? ' and checked' : ''}, {bytes(result.blob.size)}</p>}
          </div>
          {busy ? <button type="button" className="btn" onClick={() => ctl.current?.abort()}>Cancel</button>
            : !result ? <button type="button" className="btn primary" disabled={tooBig} onClick={run}>{error ? 'Try again' : 'Create file'}</button>
            : <>
              {canShare(result.blob, file) && isIOS && <button type="button" className="btn primary" onClick={share}><Icon name="share" />Save to Photos or Files</button>}
              <button type="button" className={'btn' + (isIOS && canShare(result.blob, file) ? '' : ' primary')} onClick={() => { saveBlob(result.blob, file); setNote('Your browser is handling the download.') }}><Icon name="download" />Download {EXT[format].toUpperCase()}</button>
              {canShare(result.blob, file) && !isIOS && <button type="button" className="btn" onClick={share}><Icon name="share" />Share</button>}
              {format === 'png' && 'ClipboardItem' in window && <button type="button" className="btn" onClick={copy}><Icon name="copy" />Copy image</button>}
            </>}
          {note && <p className="hint" role="status">{note}</p>}
        </aside>
      </div>
    </Dialog>
  )
}
