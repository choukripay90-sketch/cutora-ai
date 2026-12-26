// BiRefNet's deformable convolutions are exported as one gather per bilinear corner over every kernel
// point at once. For the 7x7 kernels at 256x256 that is ~410 MB per intermediate tensor, with int64
// index maths that ONNX Runtime only runs on the CPU. Browsers run out of memory there.
//
// A k x k convolution with stride k over the re-arranged samples is a weighted sum over kernel points,
// so the points can be processed in small groups and added up:
//     out = sum over groups g of conv1x1(samples of g, weights of g)
// Indices are int32 and linear, so everything stays on the GPU. The result is the same up to
// floating-point rounding; scripts/check-graph.mjs measures the difference.
import { fields, field, number, text, enc } from './narrow-graph.mjs'

const FLOAT = 1, INT32 = 6, INT64 = 7, FLOAT16 = 10
const tensor = (type, dims, raw) => Buffer.concat([...dims.map((d) => number(1, d)), number(2, type), field(9, raw)])
const named = (type, dims, raw, name) => field(5, Buffer.concat([tensor(type, dims, raw), field(8, enc.encode(name))]))
const i64 = (v) => Buffer.from(new BigInt64Array(v.map(BigInt)).buffer)
const i32 = (v) => Buffer.from(new Int32Array(v).buffer)
const f32 = (n) => Buffer.from(new Float32Array([n]).buffer)
const intAttr = (name, v) => field(5, Buffer.concat([field(1, enc.encode(name)), number(3, v), number(20, 2)]))

export function slimDeform(model, perGroup = 7) {
  let count = 0
  const result = fields(model).map((f) => {
    if (f.no !== 7) return f.raw
    const all = fields(f.body), nodes = [], inits = new Map(), consts = new Map()
    for (const n of all) {
      if (n.no === 5) { const t = fields(n.body); inits.set(text(t.find((x) => x.no === 8).body), t) }
      if (n.no !== 1) continue
      const nf = fields(n.body), node = { n, nf, op: text(nf.find((x) => x.no === 4).body), i: nf.filter((x) => x.no === 1).map((x) => text(x.body)), o: nf.filter((x) => x.no === 2).map((x) => text(x.body)) }
      nodes.push(node)
      if (node.op === 'Constant') { const t = fields(nf.find((x) => x.no === 5).body).find((x) => x.no === 5)?.body; if (t) consts.set(node.o[0], fields(t)) }
    }
    const byOut = new Map(nodes.flatMap((n) => n.o.map((o) => [o, n])))
    const dims = (t) => t.filter((x) => x.no === 1).flatMap((x) => (x.body ? packed(x.body) : [Number(x.value)]))
    const ints = (name) => { const t = consts.get(name) ?? inits.get(name), raw = t.find((x) => x.no === 9).body, v = new DataView(raw.buffer, raw.byteOffset, raw.length); return Array.from({ length: raw.length / 8 }, (_, i) => Number(v.getBigInt64(i * 8, true))) }
    const drop = new Set(), replace = new Map(), extra = []

    for (const conv of nodes) {
      const m = conv.op === 'Conv' && conv.o[0].match(/^(.*\/atrous_conv)\/Conv_output_0$/)
      if (!m) continue
      const p = m[1], out = (s) => `${p}/${s}_output_0`
      const [, , P, two, H, W] = ints(byOut.get(out('Reshape')).i[1])
      const [, , C, PH, PW] = ints(byOut.get(out('Reshape_5')).i[1])
      const w = inits.get(conv.i[1]), [O, C2, K, K2] = dims(w), raw = w.find((x) => x.no === 9).body
      if (two !== 2 || C !== C2 || K !== K2 || K * K !== P || Number(w.find((x) => x.no === 2).value) !== FLOAT16 || conv.i.length !== 2) throw new Error('Unexpected deformable layout at ' + p)
      const keep = new Set([out('offset_conv/Conv'), out('modulator_conv/Conv'), out('Sigmoid'), out('Mul'), out('Reshape'), out('Pad')])
      for (const n of nodes) if (n.op !== 'Constant' && n !== conv && n.o[0].startsWith(p + '/') && !keep.has(n.o[0]) && reaches(n, conv, byOut)) drop.add(n)

      const q = p + '/slim', made = []
      const node = (op, inputs, name, attrs = []) => { made.push(field(1, Buffer.concat([...inputs.map((x) => field(1, enc.encode(x))), field(2, enc.encode(name)), field(3, enc.encode(name)), field(4, enc.encode(op)), ...attrs]))); return name }
      const lit = (name, type, d, r) => { extra.push(named(type, d, r, `${q}/${name}`)); return `${q}/${name}` }
      const zero = lit('zero', FLOAT, [], f32(0)), one = lit('one', FLOAT, [], f32(1)), maxY = lit('maxY', FLOAT, [], f32(PH - 1)), maxX = lit('maxX', FLOAT, [], f32(PW - 1)), stride = lit('stride', INT32, [], i32([PW]))
      const ax2 = lit('ax2', INT64, [2], i64([2, 3])), ax1 = lit('ax1', INT64, [1], i64([1]))
      const flat = node('Reshape', [out('Pad'), lit('flat', INT64, [2], i64([C, PH * PW]))], q + '/features')
      // Coordinates use 32-bit floats: half precision has steps of 1/8 pixel at position 128 and above.
      const base = byOut.get(out('Add')).i.find((x) => x !== out('Reshape')), wide = [intAttr('to', FLOAT)]
      const where = node('Add', [node('Cast', [base], q + '/base', wide), node('Cast', [out('Reshape')], q + '/offsets', wide)], q + '/where')
      const sums = []
      for (let s = 0; s < P; s += perGroup) {
        const e = Math.min(P, s + perGroup), g = e - s, id = `${q}/g${s}`, L = (n) => `${id}_${n}`
        const shape = lit(`g${s}_shape`, INT64, [4], i64([1, g, H, W])), line = lit(`g${s}_line`, INT64, [1], i64([g * H * W]))
        const axis = (k, name, max) => {
          const c = node('Slice', [where, lit(`g${s}_${name}0`, INT64, [2], i64([s, k])), lit(`g${s}_${name}1`, INT64, [2], i64([e, k + 1])), ax2], L(name))
          const r = node('Reshape', [c, shape], L(name + '_r')), lo = node('Floor', [r], L(name + '_floor')), frac = node('Sub', [r, lo], L(name + '_frac')), inv = node('Sub', [one, frac], L(name + '_inv'))
          const cell = (v, n) => node('Cast', [node('Clip', [v, zero, max], L(n + '_clip'))], L(n), [intAttr('to', INT32)])
          return { idx: [cell(lo, name + '_i0'), cell(node('Add', [lo, one], L(name + '_next')), name + '_i1')], w: [inv, frac] }
        }
        const y = axis(0, 'y', maxY), x = axis(1, 'x', maxX)
        const rows = y.idx.map((v, i) => node('Mul', [v, stride], L('row' + i)))
        let acc = null
        for (const [a, b] of [[0, 0], [1, 1], [1, 0], [0, 1]]) {
          const c = `c${a}${b}`, index = node('Reshape', [node('Add', [rows[a], x.idx[b]], L(c + '_idx')), line], L(c + '_line'))
          const got = node('Reshape', [node('Gather', [flat, index], L(c + '_gather'), [intAttr('axis', 1)]), lit(`g${s}_${c}_dims`, INT64, [4], i64([C, g, H, W]))], L(c + '_full'))
          const part = node('Mul', [got, node('Cast', [node('Mul', [y.w[a], x.w[b]], L(c + '_w32'))], L(c + '_w'), [intAttr('to', FLOAT16)])], L(c + '_part'))
          acc = acc ? node('Add', [acc, part], L(c + '_sum')) : part
        }
        const mod = node('Slice', [out('Mul'), lit(`g${s}_m0`, INT64, [1], i64([s])), lit(`g${s}_m1`, INT64, [1], i64([e])), ax1], L('mod'))
        const stacked = node('Reshape', [node('Mul', [acc, mod], L('scaled')), lit(`g${s}_stack`, INT64, [4], i64([1, C * g, H, W]))], L('stacked'))
        // Weight for channel c and point j of this group sits at input channel c * g + j.
        const weights = Buffer.alloc(O * C * g * 2)
        for (let o = 0; o < O; o++) for (let c = 0; c < C; c++) for (let j = 0; j < g; j++) { const from = ((o * C + c) * P + s + j) * 2, to = ((o * C + c) * g + j) * 2; weights[to] = raw[from]; weights[to + 1] = raw[from + 1] }
        sums.push(node('Conv', [stacked, lit(`g${s}_weight`, FLOAT16, [O, C * g, 1, 1], weights)], L('conv')))
      }
      if (sums.length === 1) node('Identity', [sums[0]], conv.o[0])
      else sums.slice(1).reduce((a, b, i) => node('Add', [a, b], i === sums.length - 2 ? conv.o[0] : `${q}/total${i}`), sums[0])
      replace.set(conv, { made, weight: conv.i[1] }); count++
    }

    const removed = new Set([...replace.values()].map((r) => r.weight)), byRaw = new Map(nodes.map((n) => [n.n, n])), parts = []
    for (const n of all) {
      const node = byRaw.get(n)
      if (node && drop.has(node)) continue
      if (node && replace.has(node)) parts.push(...replace.get(node).made)
      else if (n.no === 5 && removed.has(text(fields(n.body).find((x) => x.no === 8).body))) continue
      else parts.push(n.raw)
    }
    // Constants that only fed the replaced nodes are no longer needed.
    const used = new Set(), split = parts.map((raw) => fields(raw)[0])
    for (const s of split) if (s.no === 1) for (const x of fields(s.body)) if (x.no === 1) used.add(text(x.body))
    const kept = parts.filter((_, i) => { if (split[i].no !== 1) return true; const f = fields(split[i].body); return text(f.find((x) => x.no === 4).body) !== 'Constant' || used.has(text(f.find((x) => x.no === 2).body)) })
    return field(7, Buffer.concat([...kept, ...extra]))
  })
  return { model: Buffer.concat(result), count }
}

function packed(b) { const out = []; let v = 0, s = 0; for (const c of b) { v += (c & 127) * 2 ** s; s += 7; if (c < 128) { out.push(v); v = s = 0 } } return out }

/** Is `n` upstream of `conv` within the same block? */
function reaches(n, conv, byOut) {
  if (!conv.up) {
    conv.up = new Set(); const prefix = conv.o[0].replace(/Conv_output_0$/, ''), todo = [...conv.i]
    while (todo.length) { const s = byOut.get(todo.pop()); if (s && !conv.up.has(s) && s.o[0].startsWith(prefix)) { conv.up.add(s); todo.push(...s.i) } }
  }
  return conv.up.has(n)
}
