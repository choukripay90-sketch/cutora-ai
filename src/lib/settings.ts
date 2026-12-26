import { useSyncExternalStore } from 'react'

export interface Settings {
  theme: 'dark' | 'light' | 'system'
  quality: 'auto' | 'fast' | 'precision'
  gpu: boolean
  autosave: boolean
}
const KEY = 'cutora-settings'
const defaults: Settings = { theme: 'dark', quality: 'auto', gpu: true, autosave: true }

/** Minimal observable store used across the app. */
export class Store<T> {
  private subs = new Set<() => void>()
  constructor(protected value: T) {}
  get = () => this.value
  set(patch: Partial<T>) { this.value = { ...this.value, ...patch }; this.subs.forEach((f) => f()) }
  subscribe = (f: () => void) => { this.subs.add(f); return () => { this.subs.delete(f) } }
}
export const useStore = <T,>(s: Store<T>) => useSyncExternalStore(s.subscribe, s.get)

function load(): Settings {
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') } } catch { return defaults }
}
export const settings = new Store<Settings>(load())
export function applyTheme() {
  const t = settings.get().theme
  const dark = t === 'dark' || (t === 'system' && matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.dataset.theme = dark ? 'dark' : 'light'
  document.querySelector('meta[name=theme-color]')?.setAttribute('content', dark ? '#0a0a0f' : '#f7f6fb')
}
settings.subscribe(() => {
  try { localStorage.setItem(KEY, JSON.stringify(settings.get())) } catch { /* private mode */ }
  applyTheme()
})
