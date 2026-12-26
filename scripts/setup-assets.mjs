// Downloads the pinned model weights, verifies their SHA-256, and splits the
// models and the ONNX Runtime binaries into <=20 MB parts under public/engine/.
// Parts keep every file below the 25 MB per-file limit of common static hosts.
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { narrowGraph } from './narrow-graph.mjs'
import { slimDeform } from './slim-deform.mjs'

const root = join(dirname(fileURLToPath(import.meta.url)), '..')
const cache = join(root, '.model-cache')
const out = join(root, 'public', 'engine')
const PART = 20 * 1024 * 1024
const sha = (b) => createHash('sha256').update(b).digest('hex')

const MODELS = [
  {
    id: 'u2netp',
    repo: 'BritishWerewolf/U-2-Netp',
    revision: '7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8',
    file: 'onnx/model.onnx',
  },
  {
    id: 'birefnet-lite',
    repo: 'onnx-community/BiRefNet_lite-ONNX',
    revision: 'de15b22ba131738a16dff04aab8bdf8dc32e3ac1',
    file: 'onnx/model_fp16.onnx',
  },
]
const ORT = ['ort-wasm-simd-threaded', 'ort-wasm-simd-threaded.asyncify']

async function expectedHash(m) {
  const r = await fetch(`https://huggingface.co/api/models/${m.repo}/revision/${m.revision}?blobs=true`)
  if (!r.ok) throw new Error(`Metadata request failed for ${m.repo}: ${r.status}`)
  const hit = (await r.json()).siblings.find((s) => s.rfilename === m.file)
  if (!hit?.lfs?.sha256) throw new Error(`No published hash for ${m.repo}/${m.file}`)
  return hit.lfs.sha256
}

function split(id, buf) {
  const parts = []
  for (let i = 0, n = 0; i < buf.length; i += PART, n++) {
    const chunk = buf.subarray(i, i + PART)
    const hash = sha(chunk)
    const path = `${id}.${hash.slice(0, 10)}.p${n}.bin`
    writeFileSync(join(out, path), chunk)
    parts.push({ path, bytes: chunk.length, sha256: hash })
  }
  return { bytes: buf.length, sha256: sha(buf), parts }
}

mkdirSync(cache, { recursive: true })
rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })
const manifest = {}

for (const m of MODELS) {
  const local = join(cache, `${m.id}-${m.revision.slice(0, 8)}.onnx`)
  if (!existsSync(local)) {
    const want = await expectedHash(m)
    console.log(`Downloading ${m.repo}/${m.file}`)
    const r = await fetch(`https://huggingface.co/${m.repo}/resolve/${m.revision}/${m.file}`)
    if (!r.ok) throw new Error(`Download failed: ${r.status}`)
    const buf = Buffer.from(await r.arrayBuffer())
    if (sha(buf) !== want) throw new Error(`SHA-256 mismatch for ${m.id}`)
    writeFileSync(local, buf)
  }
  let data = readFileSync(local)
  if (m.id === 'birefnet-lite') {
    const r = narrowGraph(data)
    console.log(`Nested ${r.concats} wide Concat and ${r.splits} wide Split nodes for WebGPU`)
    const d = slimDeform(r.model)
    console.log(`Regrouped ${d.count} deformable convolutions to fit browser memory`)
    data = d.model
    writeFileSync(join(cache, 'birefnet-lite.webgpu.onnx'), data)
  }
  manifest[m.id] = split(m.id, data)
}
for (const name of ORT) {
  const dist = join(root, 'node_modules', 'onnxruntime-web', 'dist')
  manifest[name] = split(name, readFileSync(join(dist, `${name}.wasm`)))
  copyFileSync(join(dist, `${name}.mjs`), join(out, `${name}.mjs`))
}
writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 1))
for (const [k, v] of Object.entries(manifest)) console.log(k, (v.bytes / 1048576).toFixed(1) + ' MB', v.parts.length + ' part(s)', v.sha256.slice(0, 16))
