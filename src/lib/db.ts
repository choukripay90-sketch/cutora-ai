import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { UserError, type DocState } from './types'

/** Project metadata and image data live in separate stores, on this device only. */
export interface Project {
  id: string
  name: string
  folder: string
  created: number
  updated: number
  w: number
  h: number
  fileName: string
  hasMask: boolean
  hasPhoto: boolean
  engine: string
  state: DocState
  thumb: Blob | null
}

let open: Promise<IDBDatabase> | null = null
function db() {
  return (open ??= new Promise((ok, fail) => {
    const r = indexedDB.open('cutora', 1)
    r.onupgradeneeded = () => { r.result.createObjectStore('projects', { keyPath: 'id' }); r.result.createObjectStore('blobs') }
    r.onsuccess = () => ok(r.result)
    r.onerror = () => { open = null; fail(new UserError('Projects cannot be saved in this browser.', 'Private browsing often blocks storage. You can still edit and export.')) }
  }))
}
async function tx<T>(stores: string[], mode: IDBTransactionMode, fn: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> {
  const d = await db()
  return new Promise((ok, fail) => {
    const t = d.transaction(stores, mode), r = fn(t)
    t.oncomplete = () => ok((r as IDBRequest<T> | undefined)?.result as T)
    t.onabort = t.onerror = () => fail(t.error?.name === 'QuotaExceededError'
      ? new UserError('This device has no storage left for projects.', 'Delete old projects or download a backup, then try again.')
      : new UserError('The project could not be saved.', 'You can still export your image.'))
  })
}
const range = (id: string) => IDBKeyRange.bound(id + '/', id + '/\uffff')

async function pipe(u: Uint8Array, s: { readable: ReadableStream; writable: WritableStream }) {
  return new Uint8Array(await new Response(new Blob([u as Uint8Array<ArrayBuffer>]).stream().pipeThrough(s as ReadableWritablePair)).arrayBuffer())
}
export const packMask = async (m: Uint8Array) => typeof CompressionStream === 'undefined' ? m.slice() : pipe(m, new CompressionStream('deflate'))
export const unpackMask = async (m: Uint8Array, size: number) => m.length === size ? m : pipe(m, new DecompressionStream('deflate'))

export const projects = {
  async list(): Promise<Project[]> { return (await tx<Project[]>(['projects'], 'readonly', (t) => t.objectStore('projects').getAll())).sort((a, b) => b.updated - a.updated) },
  get: (id: string) => tx<Project | undefined>(['projects'], 'readonly', (t) => t.objectStore('projects').get(id)),
  blob: <T,>(id: string, part: 'source' | 'mask' | 'photo') => tx<T | undefined>(['blobs'], 'readonly', (t) => t.objectStore('blobs').get(`${id}/${part}`)),
  put: (p: Project, blobs: { source?: Blob; mask?: Uint8Array; photo?: Blob | null } = {}) => tx<void>(['projects', 'blobs'], 'readwrite', (t) => {
    t.objectStore('projects').put(p)
    const b = t.objectStore('blobs')
    for (const [k, v] of Object.entries(blobs)) { if (v === null) b.delete(`${p.id}/${k}`); else if (v) b.put(v, `${p.id}/${k}`) }
  }),
  remove: (id: string) => tx<void>(['projects', 'blobs'], 'readwrite', (t) => { t.objectStore('projects').delete(id); t.objectStore('blobs').delete(range(id)) }),
  clear: () => tx<void>(['projects', 'blobs'], 'readwrite', (t) => { t.objectStore('projects').clear(); t.objectStore('blobs').clear() }),
  async duplicate(id: string) {
    const p = await projects.get(id)
    if (!p) return
    const [source, mask, photo] = [await projects.blob<Blob>(id, 'source'), await projects.blob<Uint8Array>(id, 'mask'), await projects.blob<Blob>(id, 'photo')]
    await projects.put({ ...p, id: crypto.randomUUID(), name: p.name + ' copy', created: Date.now(), updated: Date.now() }, { source, mask, photo })
  },
  /** A .cutora backup is a ZIP holding the untouched original, the mask and the edit settings. */
  async backup(id: string): Promise<Blob> {
    const p = await projects.get(id), source = await projects.blob<Blob>(id, 'source')
    if (!p || !source) throw new UserError('This project is missing its original image.', 'It may have been cleared by the browser.')
    const files: Record<string, Uint8Array> = { 'project.json': strToU8(JSON.stringify({ ...p, thumb: undefined, format: 1 })), source: new Uint8Array(await source.arrayBuffer()) }
    const mask = await projects.blob<Uint8Array>(id, 'mask'), photo = await projects.blob<Blob>(id, 'photo')
    if (mask) files.mask = mask
    if (photo) files.photo = new Uint8Array(await photo.arrayBuffer())
    if (p.thumb) files.thumb = new Uint8Array(await p.thumb.arrayBuffer())
    return new Blob([zipSync(files, { level: 0 }) as Uint8Array<ArrayBuffer>], { type: 'application/octet-stream' })
  },
  async restore(file: Blob): Promise<Project> {
    try {
      const z = unzipSync(new Uint8Array(await file.arrayBuffer()))
      const j = JSON.parse(strFromU8(z['project.json']))
      if (j.format !== 1 || !z.source || !(j.w > 0) || !(j.h > 0) || !j.state?.mask) throw new Error('format')
      const blob = (u: Uint8Array | undefined) => (u ? new Blob([u as Uint8Array<ArrayBuffer>]) : undefined)
      const p: Project = { ...j, id: crypto.randomUUID(), name: String(j.name).slice(0, 120), folder: String(j.folder ?? '').slice(0, 60), updated: Date.now(), thumb: blob(z.thumb) ?? null }
      await projects.put(p, { source: blob(z.source), mask: z.mask, photo: blob(z.photo) })
      return p
    } catch (e) { throw e instanceof UserError ? e : new UserError('This is not a readable CUTORA project file.', 'Choose a file ending in .cutora.') }
  },
}
