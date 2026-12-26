// WebGPU guarantees only 8 storage buffers per shader. BiRefNet-lite contains Concat nodes with
// up to 1024 inputs and Split nodes with up to 32 outputs, which ONNX Runtime cannot run there.
// Both operations can be nested without changing the result, so each wide node is replaced by a
// tree of narrow ones. The ONNX protobuf is edited directly; weights are copied untouched.
const dec = new TextDecoder()
export const enc = new TextEncoder()
function varint(b, p) { let r = 0n, s = 0n; for (;;) { const c = b[p++]; r |= BigInt(c & 127) << s; if (c < 128) return [r, p]; s += 7n } }
function putVar(n) { const o = []; let v = BigInt(n); do { let c = Number(v & 127n); v >>= 7n; if (v) c |= 128; o.push(c) } while (v); return Uint8Array.from(o) }
/** Top-level fields of a message as raw slices. */
export function fields(b) {
  const out = []
  for (let p = 0; p < b.length;) {
    const start = p; let key, len, value = null, body = null
    ;[key, p] = varint(b, p)
    const wire = Number(key & 7n)
    if (wire === 0) [value, p] = varint(b, p); else if (wire === 1) p += 8; else if (wire === 5) p += 4
    else if (wire === 2) { [len, p] = varint(b, p); body = b.subarray(p, p + Number(len)); p += Number(len) } else throw new Error('Unsupported wire type ' + wire)
    out.push({ no: Number(key >> 3n), body, value, raw: b.subarray(start, p) })
  }
  return out
}
export const field = (no, body) => Buffer.concat([putVar((no << 3) | 2), putVar(body.length), body])
export const number = (no, v) => Buffer.concat([putVar(no << 3), putVar(v)])
export const text = (b) => dec.decode(b)

/** A Constant node holding a 1-D int64 tensor. */
function int64Constant(name, values) {
  const raw = Buffer.from(new BigInt64Array(values.map(BigInt)).buffer)
  const tensor = Buffer.concat([number(1, values.length), number(2, 7), field(9, raw)])
  const attr = Buffer.concat([field(1, enc.encode('value')), field(5, tensor), number(20, 4)])
  return field(1, Buffer.concat([field(2, enc.encode(name)), field(3, enc.encode(name)), field(4, enc.encode('Constant')), field(5, attr)]))
}
function readInt64(tensor) {
  const f = fields(tensor), raw = f.find((x) => x.no === 9)?.body
  if (raw) { const v = new DataView(raw.buffer, raw.byteOffset, raw.length); return Array.from({ length: raw.length / 8 }, (_, i) => Number(v.getBigInt64(i * 8, true))) }
  const packed = f.find((x) => x.no === 7 && x.body)?.body
  if (!packed) return null
  const out = []; for (let p = 0; p < packed.length;) { let v; [v, p] = varint(packed, p); out.push(Number(v)) } return out
}

export function narrowGraph(model, max = 7) {
  const stats = { concats: 0, splits: 0 }
  const result = fields(model).map((f) => {
    if (f.no !== 7) return f.raw
    const all = fields(f.body), ints = new Map()
    for (const n of all) {
      if (n.no === 5) { const t = fields(n.body); if (t.find((x) => x.no === 2)?.value === 7n) ints.set(text(t.find((x) => x.no === 8).body), n.body) }
      if (n.no === 1) {
        const nf = fields(n.body)
        if (text(nf.find((x) => x.no === 4).body) !== 'Constant') continue
        const t = nf.filter((x) => x.no === 5).map((a) => fields(a.body).find((x) => x.no === 5)?.body).find(Boolean)
        if (t) ints.set(text(nf.find((x) => x.no === 2).body), t)
      }
    }
    const parts = []
    for (const n of all) {
      const nf = n.no === 1 ? fields(n.body) : []
      const op = n.no === 1 ? text(nf.find((x) => x.no === 4).body) : ''
      const ins = nf.filter((x) => x.no === 1).map((x) => x.body), outs = nf.filter((x) => x.no === 2).map((x) => x.body), rest = nf.filter((x) => x.no >= 4).map((x) => x.raw)
      const emit = (i, o, name) => parts.push(field(1, Buffer.concat([...i.map((x) => field(1, x)), ...o.map((x) => field(2, x)), field(3, enc.encode(name)), ...rest])))
      if (op === 'Concat' && ins.length > max) {
        const id = text(outs[0])
        let level = ins, k = 0
        while (level.length > max) {
          const next = []
          for (let i = 0; i < level.length; i += max) { const name = enc.encode(`${id}_part${k++}`); emit(level.slice(i, i + max), [name], text(name)); next.push(name) }
          level = next
        }
        emit(level, outs, id + '_all')
        stats.concats++
      } else if (op === 'Split' && outs.length > max) {
        const id = text(outs[0]), sizes = ins[1] && ints.has(text(ins[1])) ? readInt64(ints.get(text(ins[1]))) : null
        if (!sizes || sizes.length !== outs.length || outs.length > max * max) throw new Error('Unexpected Split layout at ' + id)
        const groups = []
        for (let i = 0; i < outs.length; i += max) groups.push({ outs: outs.slice(i, i + max), sizes: sizes.slice(i, i + max), name: `${id}_group${i}` })
        parts.push(int64Constant(id + '_groups', groups.map((g) => g.sizes.reduce((a, b) => a + b))))
        emit([ins[0], enc.encode(id + '_groups')], groups.map((g) => enc.encode(g.name)), id + '_outer')
        for (const g of groups) { parts.push(int64Constant(g.name + '_sizes', g.sizes)); emit([enc.encode(g.name), enc.encode(g.name + '_sizes')], g.outs, g.name + '_inner') }
        stats.splits++
      } else parts.push(n.raw)
    }
    return field(7, Buffer.concat(parts))
  })
  return { model: Buffer.concat(result), ...stats }
}