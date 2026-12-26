import '@fontsource-variable/inter'
import '@fontsource-variable/space-grotesk'
import { Component, StrictMode, useEffect, useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { editor } from './lib/editor'
import { applyTheme, settings, useStore } from './lib/settings'
import { Batch } from './pages/Batch'
import { Entry, Help, Home, Projects, SettingsPage, isEntry } from './pages/pages'
import { Studio } from './pages/Studio'
import './styles.css'
import { openFiles } from './ui/Intake'
import { Icon, IconButton, Logo, useRoute, type IconName } from './ui/kit'

const LINKS: [string, string][] = [['remove', 'Remover'], ['enhance', 'Enhancer'], ['upscale', 'Upscaler'], ['studio', 'Studio'], ['print', 'Print'], ['batch', 'Batch'], ['projects', 'Projects']]
const TABS: [string, string, IconName][] = [['', 'Home', 'home'], ['studio', 'Studio', 'studio'], ['batch', 'Batch', 'batch'], ['projects', 'Projects', 'projects']]
const MORE: [string, string, IconName][] = [['remove', 'Background remover', 'cutout'], ['enhance', 'Image enhancer', 'adjust'], ['upscale', 'Image upscaler', 'size'], ['print', 'Print studio', 'print'], ['settings', 'Settings', 'settings'], ['help', 'Help and tutorials', 'help']]

function App() {
  const route = useRoute(), [page, sub] = route.split('/'), s = useStore(settings), v = useStore(editor)
  const [more, setMore] = useState(false)
  const inStudio = page === 'studio' && (v.w > 0 || !!v.busy)
  useEffect(() => setMore(false), [route])
  useEffect(() => {
    const paste = (e: ClipboardEvent) => {
      if ((e.target as HTMLElement).matches?.('input,textarea')) return
      const f = [...(e.clipboardData?.files ?? [])].filter((x) => x.type.startsWith('image/'))
      if (f.length) { e.preventDefault(); void openFiles(f) }
    }
    const over = (e: DragEvent) => e.preventDefault()
    const drop = (e: DragEvent) => { e.preventDefault(); const f = [...(e.dataTransfer?.files ?? [])]; if (f.length) void openFiles(f) }
    addEventListener('paste', paste); addEventListener('dragover', over); addEventListener('drop', drop)
    return () => { removeEventListener('paste', paste); removeEventListener('dragover', over); removeEventListener('drop', drop) }
  }, [])
  useEffect(() => { if (!inStudio) document.querySelector<HTMLElement>('main h1')?.setAttribute('tabindex', '-1') }, [route, inStudio])

  const view = page === 'studio' ? <Studio panel={(sub || undefined) as never} /> : page === 'batch' ? <Batch /> : page === 'projects' ? <Projects /> : page === 'settings' ? <SettingsPage /> : page === 'help' ? <Help /> : isEntry(page) ? <Entry key={page} id={page} /> : <Home />
  if (inStudio) return view
  const dark = document.documentElement.dataset.theme === 'dark'
  return <>
    <header className="top">
      <a className="brand" href="#/" aria-label="CUTORA AI home"><Logo /><span>CUTORA AI</span></a>
      <nav aria-label="Main">{LINKS.map(([p, n]) => <a key={p} href={'#/' + p} aria-current={page === p ? 'page' : undefined}>{n}</a>)}</nav>
      <IconButton icon={dark ? 'sun' : 'moon'} label={dark ? 'Use light theme' : 'Use dark theme'} onClick={() => settings.set({ theme: dark ? 'light' : 'dark' })} key={s.theme} />
      <a className="icon-btn wide-only" href="#/help" aria-label="Help" title="Help"><Icon name="help" /></a>
      <a className="icon-btn wide-only" href="#/settings" aria-label="Settings" title="Settings"><Icon name="settings" /></a>
    </header>
    {view}
    <footer><span>CUTORA AI. Remove. Refine. Perfect.</span><a href="licenses.txt">Open-source licences</a></footer>
    <nav className="tabs" aria-label="Main, mobile">
      {TABS.map(([p, n, i]) => <a key={p} href={'#/' + p} aria-current={page === p ? 'page' : undefined}><Icon name={i} />{n}</a>)}
      <button aria-expanded={more} onClick={() => setMore(!more)}><Icon name="more" />More</button>
    </nav>
    {more && <div className="more" onClick={() => setMore(false)}><nav aria-label="More tools">{MORE.map(([p, n, i]) => <a key={p} href={'#/' + p}><Icon name={i} />{n}</a>)}</nav></div>}
  </>
}

class Boundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  render() {
    return this.state.failed ? <main className="page narrow"><h1>This screen stopped working</h1><p className="lead">Your saved projects are not affected.</p><button className="btn primary" onClick={() => { location.hash = '#/'; location.reload() }}>Reload CUTORA</button></main> : this.props.children
  }
}

applyTheme()
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', applyTheme)
createRoot(document.getElementById('root')!).render(<StrictMode><Boundary><App /></Boundary></StrictMode>)

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then((r) => {
    // Hosts without isolation headers get them from the service worker after one reload (enables multi-threading).
    if (!crossOriginIsolated && r.active && navigator.serviceWorker.controller && !sessionStorage.getItem('coi')) { sessionStorage.setItem('coi', '1'); if (!editor.isOpen) location.reload() }
  }).catch(() => {})
}
// Ask the browser not to evict projects, once something has been saved.
let asked = false
editor.subscribe(() => { if (!asked && editor.get().saved === 'saved') { asked = true; void navigator.storage?.persist?.().catch(() => {}) } })
