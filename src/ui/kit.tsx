import { useEffect, useId, useRef, useState, type ReactNode } from 'react'

const PATHS = {
  home: 'M4 11l8-7 8 7v9h-5v-6H9v6H4z', studio: 'M4 20l4-1L19 8l-3-3L5 16zM14 7l3 3', batch: 'M4 4h10v10H4zM17 8h3v12H8v-3', projects: 'M3 6h7l2 2h9v11H3z',
  more: 'M5 12h.01M12 12h.01M19 12h.01', settings: 'M4 7h10M18 7h2M4 17h2M10 17h10M16 5v4M8 15v4', help: 'M9 9a3 3 0 1 1 4 2.8c-.7.3-1 .8-1 1.7M12 17h.01M12 3a9 9 0 1 1 0 18 9 9 0 0 1 0-18z',
  camera: 'M4 7h4l2-3h4l2 3h4v13H4zM12 10a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7z', upload: 'M12 16V4M7 9l5-5 5 5M4 16v4h16v-4', paste: 'M9 4h6v3H9zM8 5H5v16h14V5h-3',
  cutout: 'M4 8V4h4M16 4h4v4M20 16v4h-4M8 20H4v-4M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8z', brush: 'M14 4l6 6-8 8H6v-6zM4 21h16', select: 'M5 5h2M10 5h4M17 5h2v2M19 10v4M19 17v2h-2M14 19h-4M7 19H5v-2M5 14v-4M5 7V5',
  adjust: 'M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8z', crop: 'M7 2v15h15M2 7h15v15',
  backdrop: 'M3 5h18v14H3zM3 16l5-5 4 4 3-3 6 6M16 9h.01', print: 'M8 4l-5 3 2 4 2-1v10h10V10l2 1 2-4-5-3a4 4 0 0 1-8 0z', size: 'M4 14v6h6M20 10V4h-6M4 20l7-7M20 4l-7 7',
  undo: 'M8 5L4 9l4 4M4 9h10a6 6 0 0 1 0 12h-3', redo: 'M16 5l4 4-4 4M20 9H10a6 6 0 0 0 0 12h3', reset: 'M5 4v5h5M5.5 9A8 8 0 1 1 4 13', eye: 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5', split: 'M12 3v18M4 6h16v12H4z', side: 'M3 5h8v14H3zM13 5h8v14h-8z', mask: 'M3 4h18v16H3zM12 8a4 4 0 1 1 0 8z', fit: 'M8 4H4v4M16 4h4v4M8 20H4v-4M16 20h4v-4M9 9h6v6H9z',
  download: 'M12 4v12M7 11l5 5 5-5M4 20h16', share: 'M12 15V3M8 7l4-4 4 4M5 11v10h14V11', close: 'M6 6l12 12M18 6L6 18', sun: 'M12 8a4 4 0 1 1 0 8 4 4 0 0 1 0-8zM12 2v2M12 20v2M2 12h2M20 12h2M5 5l1.5 1.5M17.5 17.5L19 19M5 19l1.5-1.5M17.5 6.5L19 5',
  moon: 'M20 14A8.5 8.5 0 0 1 10 4a8.5 8.5 0 1 0 10 10z', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14', check: 'M5 12l5 5 9-10', trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13', copy: 'M8 8h12v12H8zM4 16V4h12', up: 'M6 15l6-6 6 6', down: 'M6 9l6 6 6-6',
  rotate: 'M19 4v5h-5M18.5 9A8 8 0 1 0 20 13', flipH: 'M12 3v18M9 7L3 17h6zM15 7l6 10h-6z', flipV: 'M3 12h18M7 9l10-6v6zM7 15l10 6v-6z', lock: 'M6 11h12v9H6zM8 11V8a4 4 0 0 1 8 0v3', shield: 'M12 3l8 3v6c0 5-3.5 8-8 9-4.500-1-8-4-8-9V6z',
  hand: 'M12 3v18M3 12h18M9 6l3-3 3 3M9 18l3 3 3-3M6 9l-3 3 3 3M18 9l3 3-3 3', folder: 'M3 6h7l2 2h9v11H3z', wand: 'M5 19L15 9M17 3v4M15 5h4M20 11v3M18.500 12.500h3M9 4v2M8 5h2',
} as const
export type IconName = keyof typeof PATHS

export const Icon = ({ name, size = 20 }: { name: IconName; size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={PATHS[name]} /></svg>
)

/** A ring with one precisely cut quadrant lifted away from the subject at its centre. */
export const Logo = ({ size = 30 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="15" fill="#14141e" />
    <path d="M29 12.200A20 20 0 1 0 51.800 35H42.600A11 11 0 1 1 29 21.400z" fill="#8b5cf6" />
    <path d="M35 10.200A20 20 0 0 1 53.800 29H44.600A11 11 0 0 0 35 19.400z" fill="#c4b5fd" />
    <circle cx="32" cy="32" r="5" fill="#fff" />
  </svg>
)

export function IconButton({ icon, label, active, ...p }: { icon: IconName; label: string; active?: boolean } & React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type="button" className={'icon-btn' + (active ? ' on' : '')} aria-label={label} title={label} aria-pressed={active} {...p}><Icon name={icon} /></button>
}

export function Slider({ label, value, min, max, step = 1, unit = '', onChange, onCommit, disabled }: {
  label: string; value: number; min: number; max: number; step?: number; unit?: string; onChange: (v: number) => void; onCommit?: () => void; disabled?: boolean
}) {
  const id = useId(), pct = ((value - min) / (max - min)) * 100, zero = min < 0 ? (-min / (max - min)) * 100 : 0
  return (
    <div className={'slider' + (disabled ? ' off' : '')}>
      <label htmlFor={id}>{label}</label><output htmlFor={id}>{value}{unit}</output>
      <input id={id} type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        style={{ '--a': Math.min(pct, zero) + '%', '--b': Math.max(pct, zero) + '%' } as React.CSSProperties}
        onChange={(e) => onChange(+e.target.value)} onPointerUp={onCommit} onKeyUp={onCommit} onBlur={onCommit} />
    </div>
  )
}

export function Segmented<T extends string>({ label, value, options, onChange, wrap }: { label: string; value: T; options: { id: T; name: string; title?: string }[]; onChange: (v: T) => void; wrap?: boolean }) {
  return (
    <div className={'segmented' + (wrap ? ' wrap' : '')} role="group" aria-label={label}>
      {options.map((o) => <button type="button" key={o.id} title={o.title} aria-pressed={o.id === value} className={o.id === value ? 'on' : ''} onClick={() => onChange(o.id)}>{o.name}</button>)}
    </div>
  )
}

export function Toggle({ label, note, checked, onChange, disabled }: { label: string; note?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <label className={'toggle' + (disabled ? ' off' : '')}>
      <span><b>{label}</b>{note && <small>{note}</small>}</span>
      <input type="checkbox" role="switch" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} /><i aria-hidden="true" />
    </label>
  )
}

export function ColorField({ label, value, onChange, onCommit }: { label: string; value: string; onChange: (v: string) => void; onCommit?: () => void }) {
  const [text, setText] = useState(value)
  useEffect(() => setText(value), [value])
  return (
    <div className="color-field">
      <span>{label}</span>
      <input type="color" aria-label={label + ' picker'} value={value} onChange={(e) => onChange(e.target.value)} onBlur={onCommit} />
      <input type="text" aria-label={label + ' HEX'} value={text} maxLength={7} spellCheck={false}
        onChange={(e) => { setText(e.target.value); const v = e.target.value.startsWith('#') ? e.target.value : '#' + e.target.value; if (/^#[0-9a-f]{6}$/i.test(v)) onChange(v.toLowerCase()) }}
        onBlur={() => { setText(value); onCommit?.() }} />
    </div>
  )
}

export function NumberField({ label, value, min = 1, max, unit, onChange }: { label: string; value: number; min?: number; max: number; unit?: string; onChange: (v: number) => void }) {
  const [text, setText] = useState(String(value))
  useEffect(() => setText(String(value)), [value])
  const done = () => { const v = Math.round(+text); if (Number.isFinite(v) && text.trim()) onChange(Math.min(max, Math.max(min, v))); setText(String(Number.isFinite(v) && text.trim() ? Math.min(max, Math.max(min, v)) : value)) }
  return <label className="number"><span>{label}</span><input inputMode="numeric" value={text} onChange={(e) => setText(e.target.value.replace(/[^\d]/g, ''))} onBlur={done} onKeyDown={(e) => e.key === 'Enter' && done()} />{unit && <em>{unit}</em>}</label>
}

export function Dialog({ title, onClose, children, wide }: { title: string; onClose: () => void; children: ReactNode; wide?: boolean }) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => { const d = ref.current!; if (!d.open) d.showModal(); return () => d.close() }, [])
  return (
    <dialog ref={ref} className={wide ? 'wide' : ''} aria-label={title} onCancel={(e) => { e.preventDefault(); onClose() }} onClick={(e) => e.target === ref.current && onClose()}>
      <div className="dialog-body"><header><h2>{title}</h2><IconButton icon="close" label="Close" onClick={onClose} /></header>{children}</div>
    </dialog>
  )
}

export function Progress({ value, max, label }: { value?: number; max?: number; label: string }) {
  const known = value !== undefined && !!max
  return <div className={'progress' + (known ? '' : ' busy')} role="progressbar" aria-label={label} aria-valuenow={known ? Math.round((value! / max!) * 100) : undefined} aria-valuemin={0} aria-valuemax={100}><i style={known ? { width: `${Math.min(100, (value! / max!) * 100)}%` } : undefined} /></div>
}

/** Object URL that is released when the blob changes or the component unmounts. */
export function useBlobUrl(blob: Blob | null | undefined) {
  const [url, setUrl] = useState<string>()
  useEffect(() => { if (!blob) { setUrl(undefined); return } const u = URL.createObjectURL(blob); setUrl(u); return () => URL.revokeObjectURL(u) }, [blob])
  return url
}
export const BlobImage = ({ blob, alt }: { blob: Blob | null; alt: string }) => { const u = useBlobUrl(blob); return u ? <img src={u} alt={alt} draggable={false} /> : <span className="no-thumb" /> }

export const go = (path: string) => { location.hash = '#/' + path }
export function useRoute() {
  const [r, set] = useState(location.hash.slice(2))
  useEffect(() => { const f = () => { set(location.hash.slice(2)); scrollTo(0, 0) }; addEventListener('hashchange', f); return () => removeEventListener('hashchange', f) }, [])
  return r
}
