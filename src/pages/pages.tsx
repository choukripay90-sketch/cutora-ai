import { useEffect, useRef, useState } from 'react'
import { projects, type Project } from '../lib/db'
import { bytes, isIOS, isMobile, isStandalone } from '../lib/device'
import { editor } from '../lib/editor'
import { clearModelCache, modelCacheInfo } from '../lib/engine'
import { settings, useStore } from '../lib/settings'
import { UserError, type RemovalMode } from '../lib/types'
import { saveBlob } from '../ui/ExportDialog'
import { Intake, openSample } from '../ui/Intake'
import { BlobImage, Dialog, Icon, IconButton, Segmented, Toggle, go, type IconName } from '../ui/kit'
import { MODES } from './Studio'

/* ------------------------------------------------ home */

/** Real output: sample-cutout.webp was exported by this app from sample.png. */
export function Demo() {
  const [x, setX] = useState(50)
  return (
    <figure className="demo">
      <div className="demo-view checker" style={{ '--x': x + '%' } as React.CSSProperties}>
        <img src="sample-cutout.webp" alt="Sample with its background removed" width={1200} height={1200} />
        <img className="before" src="sample.webp" alt="Sample before" width={1200} height={1200} />
        <i className="bar" aria-hidden="true" />
        <input type="range" min={0} max={100} value={x} aria-label="Compare before and after" onChange={(e) => setX(+e.target.value)} />
      </div>
      <figcaption>Drag to compare. Our own sample illustration, cut out by this app's Precision model.</figcaption>
    </figure>
  )
}

const TOOLS: { path: string; name: string; note: string; icon: IconName }[] = [
  { path: 'remove', name: 'Remove background', note: 'Photos, products, people, pets', icon: 'cutout' },
  { path: 'transparent', name: 'Create transparent PNG', note: 'Logos and artwork, lines kept intact', icon: 'mask' },
  { path: 'replace', name: 'Replace background', note: 'Colour, gradient, scene or your photo', icon: 'backdrop' },
  { path: 'enhance', name: 'Enhance image', note: 'Light, colour, noise and sharpness', icon: 'adjust' },
  { path: 'upscale', name: 'Upscale resolution', note: 'Up to 8× or 8K, clean interpolation', icon: 'size' },
  { path: 'print', name: 'Prepare print-ready design', note: 'Shirts, stickers, cases and posters', icon: 'print' },
  { path: 'batch', name: 'Batch processing', note: 'Many images, one ZIP', icon: 'batch' },
]

export function Home() {
  const [recent, setRecent] = useState<Project[]>([])
  useEffect(() => { projects.list().then((l) => setRecent(l.slice(0, 6))).catch(() => {}) }, [])
  return (
    <main className="page home">
      <section className="hero">
        <div className="hero-copy">
          <h1>Perfect images. Zero backgrounds.</h1>
          <p className="lead">Remove unwanted backgrounds, preserve the details that matter and export professional-quality images.</p>
          <Intake large />
          <p className="hint"><button className="link" onClick={() => void openSample()}>Try it with the sample image</button></p>
        </div>
        <Demo />
      </section>
      {recent.length > 0 && <section><div className="section-head"><h2>Recent projects</h2><a href="#/projects">See all</a></div>
        <div className="recent">{recent.map((p) => <button key={p.id} onClick={() => { void editor.openProject(p.id); go('studio/cutout') }}><span className="thumb checker"><BlobImage blob={p.thumb} alt="" /></span><b>{p.name}</b></button>)}</div></section>}
      <section><h2>Go straight to a tool</h2>
        <div className="tool-list">{TOOLS.map((t) => <a key={t.path} href={'#/' + t.path}><Icon name={t.icon} size={22} /><span><b>{t.name}</b><small>{t.note}</small></span></a>)}</div>
      </section>
      <section className="facts">
        <div><Icon name="shield" /><p><b>Your images stay with you.</b> Everything runs in your browser. There is no upload server and no account.</p></div>
        <div><Icon name="lock" /><p><b>Your artwork stays yours.</b> Removal only changes transparency. Kept pixels are copied exactly, with no watermark.</p></div>
        <div><Icon name="download" /><p><b>One small download first.</b> The AI model is fetched on first use, about 19 MB for the Fast model{isMobile ? '' : ', or 137 MB if your computer uses the Precision model'}. After that it works offline.</p></div>
      </section>
      <InstallHint />
    </main>
  )
}

export function InstallHint() {
  if (isStandalone()) return null
  return <section className="install"><h2>Keep CUTORA on your home screen</h2>
    {isIOS ? <p>In Safari, tap Share, then Add to Home Screen, then Add.</p>
      : isMobile ? <p>Open the browser menu and choose Install app or Add to Home screen.</p>
      : <p>On a computer, use the install icon in the address bar. On iPhone, open this page in Safari, tap Share, then Add to Home Screen.</p>}</section>
}

/* ------------------------------------------------ single-tool entry pages */

const ENTRY: Record<string, { title: string; text: string; to: string; auto: boolean; mode?: RemovalMode; modes?: boolean }> = {
  remove: { title: 'Background remover', text: 'Choose what kind of image it is, then add it. Removal starts straight away.', to: 'cutout', auto: true, modes: true },
  transparent: { title: 'Transparent PNG', text: 'Best for logos, text and illustrations on one flat colour. Matching colours inside your design are kept.', to: 'cutout', auto: true, mode: 'artwork' },
  replace: { title: 'Replace background', text: 'The subject is cut out first, then you pick what goes behind it.', to: 'backdrop', auto: true },
  enhance: { title: 'Image enhancer', text: 'Adjust light, colour, noise and sharpness. The background is left alone.', to: 'adjust', auto: false },
  upscale: { title: 'Image upscaler', text: 'Enlarge to 2×, 4×, 8×, 4K, 8K or an exact size. This uses high-quality interpolation, not AI, so it does not invent detail.', to: 'size', auto: false },
  print: { title: 'Print studio', text: 'Cut out your artwork, then place it on a print canvas with margins, alignment and an optional outline.', to: 'print', auto: true, mode: 'artwork' },
}
export const isEntry = (r: string) => r in ENTRY
export function Entry({ id }: { id: string }) {
  const e = ENTRY[id], [mode, setMode] = useState<RemovalMode>(e.mode ?? 'auto'), v = useStore(editor)
  return (
    <main className="page narrow"><h1>{e.title}</h1><p className="lead">{e.text}</p>
      {e.modes && <><Segmented wrap label="Image type" value={mode} onChange={setMode} options={MODES} /><p className="hint">{MODES.find((m) => m.id === mode)!.title}.</p></>}
      <Intake to={e.to} auto={e.auto} mode={e.modes ? mode : e.mode} large />
      {v.w > 0 && <button className="btn" onClick={() => go('studio/' + e.to)}>Continue with {v.name}</button>}
    </main>
  )
}

/* ------------------------------------------------ projects */

export function Projects() {
  const [list, setList] = useState<Project[] | null>(null), [q, setQ] = useState(''), [folder, setFolder] = useState('*')
  const [edit, setEdit] = useState<Project | null>(null), [del, setDel] = useState<Project | null>(null), [error, setError] = useState('')
  const file = useRef<HTMLInputElement>(null)
  const load = () => projects.list().then(setList).catch((e) => { setList([]); setError((e as UserError).message) })
  useEffect(() => { void load() }, [])
  const act = async (f: () => Promise<unknown>) => { setError(''); try { await f() } catch (e) { setError(e instanceof UserError ? `${e.message} ${e.hint}` : 'That did not work. Please try again.') } await load() }
  const folders = [...new Set((list ?? []).map((p) => p.folder).filter(Boolean))].sort()
  const shown = (list ?? []).filter((p) => (folder === '*' || p.folder === folder) && p.name.toLowerCase().includes(q.toLowerCase()))
  return (
    <main className="page">
      <div className="page-head"><div><h1>My projects</h1><p className="lead">Saved in this browser only. Clearing browser data deletes them, so download a backup of anything important.</p></div>
        <button className="btn" onClick={() => file.current?.click()}><Icon name="upload" />Restore backup</button></div>
      <input ref={file} type="file" hidden accept=".cutora,application/octet-stream,application/zip" onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void act(() => projects.restore(f)) }} />
      {error && <p className="callout bad" role="alert">{error}</p>}
      {!!list?.length && <div className="filters"><input type="search" aria-label="Search projects" placeholder="Search" value={q} onChange={(e) => setQ(e.target.value)} />
        {folders.length > 0 && <Segmented wrap label="Folder" value={folder} onChange={setFolder} options={[{ id: '*', name: 'All' }, ...folders.map((f) => ({ id: f, name: f }))]} />}</div>}
      {list && !list.length && <div className="empty"><Icon name="projects" size={30} /><b>No projects yet</b><span>Images you edit are saved here automatically.</span><button className="btn primary" onClick={() => go('remove')}>Remove a background</button></div>}
      {!!list?.length && !shown.length && <p>No project matches that search.</p>}
      <div className="project-grid">
        {shown.map((p) => <article key={p.id}>
          <button className="thumb checker" aria-label={`Open ${p.name}`} onClick={() => { void editor.openProject(p.id); go('studio/cutout') }}><BlobImage blob={p.thumb} alt="" /></button>
          <b title={p.name}>{p.name}</b><small>{p.w} × {p.h} px, {new Date(p.updated).toLocaleDateString()}{p.folder && `, ${p.folder}`}</small>
          <div className="job-actions"><IconButton icon="settings" label="Rename or move to folder" onClick={() => setEdit(p)} /><IconButton icon="copy" label="Duplicate" onClick={() => void act(() => projects.duplicate(p.id))} />
            <IconButton icon="download" label="Download backup" onClick={() => void act(async () => saveBlob(await projects.backup(p.id), p.name + '.cutora'))} /><IconButton icon="trash" label="Delete" onClick={() => setDel(p)} /></div>
        </article>)}
      </div>
      {edit && <Dialog title="Project details" onClose={() => setEdit(null)}><form className="form" onSubmit={(e) => {
        e.preventDefault()
        const d = new FormData(e.currentTarget), name = String(d.get('name')).trim() || edit.name, dir = String(d.get('folder')).trim()
        void act(async () => { const p = await projects.get(edit.id); if (p) await projects.put({ ...p, name, folder: dir }); if (editor.get().id === edit.id) editor.set({ name }) }); setEdit(null)
      }}><label className="text-field"><span>Name</span><input name="name" defaultValue={edit.name} maxLength={100} /></label><label className="text-field"><span>Folder (optional)</span><input name="folder" defaultValue={edit.folder} list="folders" maxLength={60} /></label><datalist id="folders">{folders.map((f) => <option key={f} value={f} />)}</datalist><button className="btn primary">Save</button></form></Dialog>}
      {del && <Dialog title="Delete this project?" onClose={() => setDel(null)}><p>"{del.name}" and its original image will be removed from this device. This cannot be undone.</p><div className="row"><button className="btn danger" onClick={() => { const id = del.id; setDel(null); if (editor.get().id === id) { editor.set({ saved: 'off' }); editor.close() } void act(() => projects.remove(id)) }}>Delete project</button><button className="btn" onClick={() => setDel(null)}>Keep it</button></div></Dialog>}
    </main>
  )
}

/* ------------------------------------------------ settings and help */

export function SettingsPage() {
  const s = useStore(settings), [cache, setCache] = useState({ fast: false, precision: false }), [used, setUsed] = useState(''), [ask, setAsk] = useState(false)
  const check = () => { void modelCacheInfo().then(setCache); void navigator.storage?.estimate?.().then((e) => setUsed(bytes(e.usage ?? 0))) }
  useEffect(check, [])
  return (
    <main className="page narrow settings"><h1>Settings</h1>
      <section><h2>Appearance</h2><Segmented label="Theme" value={s.theme} onChange={(theme) => settings.set({ theme })} options={[{ id: 'dark', name: 'Dark' }, { id: 'light', name: 'Light' }, { id: 'system', name: 'Match device' }]} /></section>
      <section><h2>Background removal model</h2>
        <Segmented wrap label="Model" value={s.quality} onChange={(quality) => settings.set({ quality })} options={[{ id: 'auto', name: 'Automatic' }, { id: 'fast', name: 'Fast' }, { id: 'precision', name: 'Precision' }]} />
        <p className="hint">Fast (U²-Netp) downloads about 19 MB and works on phones. Precision (BiRefNet-lite) downloads about 137 MB, needs a browser with WebGPU and far more memory, takes longer, and gives finer edges. Automatic picks Precision only on computers with a strong graphics processor, and Fast everywhere else, including phones and most laptops.</p>
        {isMobile && s.quality === 'precision' && <p className="callout">Precision may run out of memory on a phone and reload the page. Your saved projects are kept.</p>}
        <Toggle label="Use the graphics processor" note="Required for the Precision model. Turn it off if your graphics driver causes problems." checked={s.gpu} onChange={(gpu) => settings.set({ gpu })} />
        <p className="hint">On this device: Fast {cache.fast ? 'downloaded' : 'not downloaded'}, Precision {cache.precision ? 'downloaded' : 'not downloaded'}.</p>
        <button className="btn" disabled={!cache.fast && !cache.precision} onClick={async () => { await clearModelCache(); check() }}>Delete downloaded models</button></section>
      <section><h2>Privacy and storage</h2>
        <p>All processing happens on this device. The page's security policy blocks it from sending data to any other server. Exports leave out GPS and camera data unless you choose to keep it.</p>
        <Toggle label="Save projects automatically" checked={s.autosave} onChange={(autosave) => settings.set({ autosave })} />
        <p className="hint">{used && `Using ${used} in this browser.`}</p>
        <button className="btn danger" onClick={() => setAsk(true)}>Delete all projects</button></section>
      {ask && <Dialog title="Delete all projects?" onClose={() => setAsk(false)}><p>Every saved project and original image in this browser will be removed. This cannot be undone.</p><div className="row"><button className="btn danger" onClick={async () => { editor.set({ saved: 'off' }); editor.close(); await projects.clear(); setAsk(false); check() }}>Delete everything</button><button className="btn" onClick={() => setAsk(false)}>Keep them</button></div></Dialog>}
    </main>
  )
}

const HELP: [string, string[]][] = [
  ['Remove a background', ['Upload an image or take a photo. Removal starts by itself.', 'Use the slider or hold the eye button to compare with the original.', 'Switch the preview to black and white to spot leftover pixels.', 'Export. PNG keeps real transparency; the checkerboard is only a preview.']],
  ['Fix mistakes by hand', ['Brush, then Erase or Restore, paints directly on the transparency.', 'Magic only changes colours similar to where you start.', 'Select, then Draw area, then Find subject inside with AI helps when the wrong thing was picked.', 'Every step can be undone, and your original is never changed.']],
  ['Logos, text and line art', ['Use Artwork mode for designs on one flat colour.', 'It clears only the backdrop connected to the image border, so white text or black lines inside survive.', 'Closed gaps, such as the inside of an O, are kept until you tap Also clear enclosed areas.', 'If you see a pale fringe, turn off Original Integrity and raise Remove edge colour.']],
  ['Print-on-demand', ['Open Print and pick a canvas. The artwork is scaled to fit and never stretched.', 'Check it on light and dark fabric.', 'Use the Print ready export for a 300 DPI tag. The tag does not add detail.', 'Marketplace rules change, so check their current sizes.']],
  ['When results are poor', ['Low contrast, glass, smoke and overlapping subjects are hard for any model. No tool gets every image right.', 'Try Precision mode on a computer, or Portrait for hair.', 'If a large image fails on a phone, close other tabs or use a computer.']],
]
export function Help() {
  return (
    <main className="page narrow"><h1>Help and tutorials</h1>
      {HELP.map(([t, steps], i) => <details key={t} open={i === 0}><summary>{t}</summary><ol>{steps.map((x) => <li key={x}>{x}</li>)}</ol></details>)}
      <details><summary>Keyboard shortcuts</summary><dl className="keys">{[['E, R, M', 'Erase, Restore, Magic brush'], ['H', 'Move the view'], ['[ and ]', 'Brush size'], ['Ctrl or Cmd + Z', 'Undo'], ['Ctrl or Cmd + Shift + Z', 'Redo'], ['+ and -', 'Zoom, with the canvas focused']].map(([k, d]) => <div key={k}><dt>{k}</dt><dd>{d}</dd></div>)}</dl></details>
      <details><summary>File formats</summary><p>Opens PNG, JPG, WebP, HEIC, AVIF, BMP and TIFF where your browser can decode them. Colours are converted to sRGB. Exports PNG, JPG and WebP.</p></details>
      <details><summary>Not in this version</summary><p>AI super-resolution, AI portrait restoration, AI-generated backgrounds and cloud sync are not included, so you will not find buttons for them.</p></details>
      <InstallHint />
    </main>
  )
}
