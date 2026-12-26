import { useRef, useState } from 'react'
import { addToBatch, applyToAll, batch, batchSettings, cancelBatch, clearBatch, moveJob, patchJob, removeJob, requeue, runBatch, zipResults, type BatchSettings, type Job } from '../lib/batch'
import { ACCEPT } from '../lib/decode'
import { bytes } from '../lib/device'
import { PRESETS } from '../lib/enhance'
import { useStore } from '../lib/settings'
import { CANVASES } from '../lib/sizes'
import { saveBlob } from '../ui/ExportDialog'
import { BlobImage, ColorField, Dialog, Icon, IconButton, Progress, Segmented, Slider, Toggle } from '../ui/kit'
import { MODES } from './Studio'

function SettingsForm({ s, set }: { s: BatchSettings; set: (p: Partial<BatchSettings>) => void }) {
  return (
    <div className="form">
      <Toggle label="Remove background" checked={s.remove} onChange={(remove) => set({ remove })} />
      {s.remove && <label className="select"><span>Mode</span><select value={s.mode} onChange={(e) => set({ mode: e.target.value as BatchSettings['mode'] })}>{MODES.filter((m) => m.id !== 'multi').map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</select></label>}
      <Toggle label="Solid background colour" note="Off keeps transparency" checked={!!s.bg} onChange={(x) => set({ bg: x ? '#ffffff' : '' })} />
      {s.bg && <ColorField label="Colour" value={s.bg} onChange={(bg) => set({ bg })} />}
      <label className="select"><span>Enhance</span><select value={s.enhance} onChange={(e) => set({ enhance: e.target.value })}><option value="">Off</option>{PRESETS.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="select"><span>Canvas</span><select value={s.canvas} onChange={(e) => set({ canvas: e.target.value })}><option value="">Original size</option>{CANVASES.map((c) => <option key={c.id} value={c.id}>{c.name}, {c.w} × {c.h}</option>)}</select></label>
      <Segmented label="Enlarge" value={String(s.scale) as '1' | '2' | '4'} onChange={(x) => set({ scale: +x as 1 | 2 | 4 })} options={[{ id: '1', name: '1×' }, { id: '2', name: '2×' }, { id: '4', name: '4×' }]} />
      {s.scale > 1 && <p className="hint">Standard interpolation, not AI. It adds pixels, not detail.</p>}
      <Segmented label="Format" value={s.format} onChange={(format) => set({ format })} options={[{ id: 'png', name: 'PNG' }, { id: 'jpeg', name: 'JPG' }, { id: 'webp', name: 'WebP' }]} />
      {s.format === 'jpeg' && !s.bg && <p className="hint">JPG has no transparency. Clear areas become white.</p>}
      {s.format !== 'png' && <Slider label="Quality" value={s.quality} min={40} max={100} onChange={(quality) => set({ quality })} />}
    </div>
  )
}

const STATUS: Record<Job['status'], string> = { queued: 'Waiting', running: 'Working', completed: 'Ready', failed: 'Failed', cancelled: 'Cancelled' }

export function Batch() {
  const { jobs, running } = useStore(batch), s = useStore(batchSettings)
  const [edit, setEdit] = useState<string | null>(null), [zipping, setZipping] = useState(false), [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const done = jobs.filter((j) => j.status === 'completed').length, waiting = jobs.filter((j) => j.status === 'queued').length
  const stale = jobs.some((j) => j.status === 'completed' && j.used !== JSON.stringify(j.own ?? s))
  const editing = jobs.find((j) => j.id === edit)
  return (
    <main className="page batch">
      <div className="page-head"><div><h1>Batch processing</h1><p className="lead">One set of settings, many images. They are processed one at a time on this device.</p></div>
        <button className="btn" onClick={() => file.current?.click()}><Icon name="plus" />Add images</button></div>
      <input ref={file} type="file" multiple hidden accept={ACCEPT} data-testid="batch-file" onChange={(e) => { if (e.target.files) addToBatch([...e.target.files]); e.target.value = '' }} />
      <div className="batch-grid">
        <section>
          {jobs.length > 0 && <div className="batch-bar">
            {running ? <button className="btn" onClick={cancelBatch}>Stop</button>
              : <button className="btn primary" disabled={!waiting && !stale && !jobs.some((j) => j.status === 'failed' || j.status === 'cancelled')} onClick={() => { if (!waiting) requeue(); void runBatch() }}>{waiting ? `Process ${waiting} image${waiting > 1 ? 's' : ''}` : stale ? 'Process again with new settings' : 'Retry unfinished'}</button>}
            <button className="btn" disabled={!done || running || zipping} onClick={async () => { setZipping(true); setError(''); try { saveBlob(await zipResults(), 'cutora-batch.zip') } catch { setError('The ZIP could not be created. Download the files one by one.') } finally { setZipping(false) } }}><Icon name="download" />{zipping ? 'Packing' : 'Download ZIP'}</button>
            <span role="status">{done} of {jobs.length} ready</span>
            <button className="link" disabled={running} onClick={clearBatch}>Clear list</button>
          </div>}
          {running && <Progress label="Batch progress" value={jobs.filter((j) => !['queued', 'running'].includes(j.status)).length} max={jobs.length} />}
          {error && <p className="callout bad" role="alert">{error}</p>}
          {!jobs.length && <button className="empty" onClick={() => file.current?.click()}><Icon name="batch" size={30} /><b>Add images to begin</b><span>Choose or drop several files at once.</span></button>}
          <ol className="jobs">
            {jobs.map((j, i) => (
              <li key={j.id} className={j.status}>
                <div className="thumb checker"><BlobImage blob={j.result ?? j.file} alt="" /></div>
                <div className="job-info"><b title={j.file.name}>{j.file.name}</b>
                  <small>{j.status === 'running' ? j.stage || 'Working' : j.status === 'completed' ? `Ready, ${j.size} px, ${bytes(j.result!.size)}` : STATUS[j.status]}{j.own ? ', own settings' : ''}</small>
                  {j.error && <small className="err">{j.error}</small>}
                  {j.status === 'running' && <Progress label={j.stage} />}</div>
                <div className="job-actions">
                  {j.result && <IconButton icon="download" label={`Download ${j.name}`} onClick={() => saveBlob(j.result!, j.name)} />}
                  {(j.status === 'failed' || j.status === 'cancelled') && <IconButton icon="reset" label="Retry" onClick={() => { requeue(j.id); void runBatch() }} />}
                  <IconButton icon="settings" label="Settings for this image" disabled={j.status === 'running'} onClick={() => setEdit(j.id)} />
                  <IconButton icon="up" label="Move up" disabled={i === 0} onClick={() => moveJob(j.id, -1)} />
                  <IconButton icon="down" label="Move down" disabled={i === jobs.length - 1} onClick={() => moveJob(j.id, 1)} />
                  <IconButton icon="close" label="Remove from list" disabled={j.status === 'running'} onClick={() => removeJob(j.id)} />
                </div>
              </li>
            ))}
          </ol>
        </section>
        <aside className="panel"><h2>Settings for all</h2><SettingsForm s={s} set={(p) => batchSettings.set(p)} /></aside>
      </div>
      {editing && <Dialog title="Settings for this image" onClose={() => setEdit(null)}>
        <SettingsForm s={editing.own ?? s} set={(p) => patchJob(editing.id, { own: { ...(editing.own ?? s), ...p } })} />
        <div className="row"><button className="btn" onClick={() => { patchJob(editing.id, { own: null }); setEdit(null) }}>Use shared settings</button><button className="btn" onClick={() => { applyToAll(editing.own ?? s); setEdit(null) }}>Apply to all</button></div>
      </Dialog>}
    </main>
  )
}
