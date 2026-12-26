import type { ModelId, RemovalMode } from './types'

export interface Capability { ok: boolean; strong: boolean; failed: boolean }
export interface ModelChoice { mode: RemovalMode; quality: 'auto' | 'fast' | 'precision'; allowGpu: boolean; gpu: Capability; mobile: boolean }

/** Which model to run. The large one is only automatic where it will not bog the device down. */
export function chooseModel(c: ModelChoice): ModelId {
  if (c.quality === 'fast' || !c.allowGpu || !c.gpu.ok) return 'u2netp'
  if (c.quality === 'precision') return 'birefnet-lite'
  if (c.mobile) return 'u2netp' // page and GPU share a tight memory budget
  return c.mode === 'precision' || c.gpu.strong ? 'birefnet-lite' : 'u2netp'
}

/** Integrated Intel graphics can run the large model, but take about half a minute per image. */
export function capability(adapter: { features: { has(x: string): boolean }; info?: { vendor?: string; isFallbackAdapter?: boolean } } | null | undefined): Capability {
  const ok = !!adapter?.features.has('shader-f16'), vendor = adapter?.info?.vendor?.toLowerCase() ?? ''
  return { ok, strong: ok && !!vendor && vendor !== 'intel' && !adapter?.info?.isFallbackAdapter, failed: false }
}
