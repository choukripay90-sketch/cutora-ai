import { useRef, useState } from 'react'
import { addToBatch } from '../lib/batch'
import { ACCEPT } from '../lib/decode'
import { editor } from '../lib/editor'
import type { RemovalMode } from '../lib/types'
import { Icon, go } from './kit'

/** Opens files: one goes to the studio, several go to batch processing. */
export async function openFiles(files: File[], o: { to?: string; auto?: boolean; mode?: RemovalMode } = {}) {
  if (!files.length) return
  if (files.length > 1) { addToBatch(files); go('batch'); return }
  const opening = editor.open(files[0], files[0].name || 'Pasted image')
  go('studio/' + (o.to ?? 'cutout'))
  if (await opening && (o.auto ?? true)) {
    if (editor.get().hasAlpha) editor.set({ notice: { kind: 'info', text: 'This image already has transparency, so nothing was removed.', hint: 'Use Remove background if you want to run it anyway.' } })
    else await editor.remove(o.mode ?? 'auto')
  }
}

export async function openSample() {
  const r = await fetch('sample.png')
  await openFiles([new File([await r.blob()], 'cutora-sample.png', { type: 'image/png' })])
}

export function Intake({ to = 'cutout', auto = true, mode, large }: { to?: string; auto?: boolean; mode?: RemovalMode; large?: boolean }) {
  const pick = useRef<HTMLInputElement>(null), cam = useRef<HTMLInputElement>(null)
  const [over, setOver] = useState(false), [note, setNote] = useState('')
  const take = (l: FileList | null) => { if (l?.length) void openFiles([...l], { to, auto, mode }) }
  const canPaste = typeof navigator !== 'undefined' && !!navigator.clipboard?.read
  async function paste() {
    try {
      for (const it of await navigator.clipboard.read()) {
        const t = it.types.find((x) => x.startsWith('image/'))
        if (t) { await openFiles([new File([await it.getType(t)], 'pasted-image.png', { type: t })], { to, auto, mode }); return }
      }
      setNote('There is no image on the clipboard.')
    } catch { setNote('The browser did not allow reading the clipboard. Copy an image and press Ctrl or Cmd + V.') }
  }
  return (
    <div className={'intake' + (over ? ' over' : '') + (large ? ' large' : '')}
      onDragOver={(e) => { e.preventDefault(); setOver(true) }} onDragLeave={() => setOver(false)}
      onDrop={(e) => { e.preventDefault(); e.stopPropagation(); setOver(false); take(e.dataTransfer.files) }}>
      <i className="c tl" /><i className="c tr" /><i className="c bl" /><i className="c br" />
      <button type="button" className="btn primary big" onClick={() => pick.current?.click()}><Icon name="upload" />Upload image</button>
      <button type="button" className="btn big" onClick={() => cam.current?.click()}><Icon name="camera" />Take photo</button>
      {canPaste && <button type="button" className="link" onClick={paste}>Paste from clipboard</button>}
      <p className="drop-hint">or drop images here. Several at once open in Batch.</p>
      <p className="hint">PNG, JPG, WebP, HEIC, AVIF, BMP or TIFF</p>
      {note && <p className="hint" role="status">{note}</p>}
      <input ref={pick} type="file" accept={ACCEPT} multiple hidden data-testid="file" onChange={(e) => { take(e.target.files); e.target.value = '' }} />
      <input ref={cam} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { take(e.target.files); e.target.value = '' }} />
    </div>
  )
}
