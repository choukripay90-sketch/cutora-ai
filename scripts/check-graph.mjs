// Verifies that slim-deform.mjs does not change results: cuts single deformable-convolution blocks out
// of the original and the rewritten model, runs both on the same random features, and compares.
import { existsSync, readFileSync } from 'node:fs'
import * as ort from 'onnxruntime-web/wasm'
import { fields, field, number, text, enc, narrowGraph } from './narrow-graph.mjs'
import { slimDeform } from './slim-deform.mjs'

const file = '.model-cache/birefnet-lite-de15b22b.onnx'
if (!existsSync(file)) throw new Error('Run "npm run setup" first')
const original = readFileSync(file), slim = slimDeform(narrowGraph(original).model).model
ort.env.wasm.numThreads = 1

const FLOAT16 = 10
const io = (no, name, dims) => field(no, Buffer.concat([field(1, enc.encode(name)), field(2, field(1, Buffer.concat([number(1, FLOAT16), field(2, Buffer.concat(dims.map((d) => field(1, number(1, d)))))])))]))
function cut(model, input, output, inDims, outDims) {
  return Buffer.concat(fields(model).map((f) => {
    if (f.no !== 7) return f.raw
    const all = fields(f.body), by = new Map(), init = new Map()
    for (const n of all) { if (n.no === 1) for (const x of fields(n.body)) if (x.no === 2) by.set(text(x.body), n); if (n.no === 5) init.set(text(fields(n.body).find((x) => x.no === 8).body), n) }
    const need = new Set(), todo = [output]
    while (todo.length) { const name = todo.pop(); if (name === input) continue; const n = by.get(name) ?? init.get(name); if (!n || need.has(n)) continue; need.add(n); if (n.no === 1) for (const x of fields(n.body)) if (x.no === 1) todo.push(text(x.body)) }
    return field(7, Buffer.concat([...all.filter((n) => need.has(n) || n.no === 2).map((n) => n.raw), io(11, input, inDims), io(12, output, outDims)]))
  }))
}
const toHalf = (v) => { const f = new Float32Array([v]), b = new Uint32Array(f.buffer)[0], s = (b >>> 16) & 0x8000, e = ((b >>> 23) & 255) - 112; return e <= 0 ? s : s | (e << 10) | ((b >>> 13) & 1023) }
const fromHalf = (h) => { const e = (h >> 10) & 31, m = h & 1023, s = h & 0x8000 ? -1 : 1; return e ? s * 2 ** (e - 15) * (1 + m / 1024) : s * m * 2 ** -24 }
const values = (d) => (d instanceof Uint16Array ? Float32Array.from(d, fromHalf) : Float32Array.from(d))

let failed = false
for (const [block, size] of [['decoder_block4/dec_att/aspp1', 32], ['decoder_block4/dec_att/aspp_deforms.1', 32], ['decoder_block4/dec_att/aspp_deforms.2', 32], ['decoder_block3/dec_att/aspp_deforms.2', 64]]) {
  const level = block.split('/')[0], input = `/decoder/${level}/relu_in/Relu_output_0`, output = `/decoder/${block}/atrous_conv/Conv_output_0`
  let seed = 7; const x = Uint16Array.from({ length: 64 * size * size }, () => toHalf(Math.max(0, ((seed = (seed * 48271) % 2147483647) / 2147483647) * 3 - 1)))
  const run = async (m) => { const s = await ort.InferenceSession.create(new Uint8Array(cut(m, input, output, [1, 64, size, size], [1, 256, size, size]))), r = await s.run({ [input]: new ort.Tensor('float16', typeof Float16Array === 'undefined' ? x : new Float16Array(x.buffer), [1, 64, size, size]) }); const v = values(r[output].data); await s.release(); return v }
  const a = await run(original), b = await run(slim)
  let worst = 0, sum = 0, power = 0; for (let i = 0; i < a.length; i++) { const d = Math.abs(a[i] - b[i]); worst = Math.max(worst, d); sum += d * d; power += a[i] * a[i] }
  const rel = Math.sqrt(sum / power); if (!(rel < 0.005)) failed = true
  console.log(`${block} at ${size}x${size}: largest difference ${worst.toExponential(2)}, relative RMS ${rel.toExponential(2)}, signal RMS ${Math.sqrt(power / a.length).toFixed(4)}`)
}
if (failed) { console.error('Rewritten blocks differ from the original'); process.exit(1) }
