// Collects the licence texts of everything shipped to users into public/licenses.txt.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
const deps = Object.keys(JSON.parse(readFileSync('package.json', 'utf8')).dependencies)
let out = `CUTORA AI: third-party components

AI models
---------
U-2-Netp (background removal, Fast). Apache License 2.0.
  Authors: Xuebin Qin and others, https://github.com/xuebinqin/U-2-Net
  ONNX file: https://huggingface.co/BritishWerewolf/U-2-Netp
BiRefNet-lite (background removal, Precision). MIT License.
  Authors: Peng Zheng and others, https://github.com/ZhengPeng7/BiRefNet
  ONNX file: https://huggingface.co/onnx-community/BiRefNet_lite-ONNX
  Changed for this app: wide Concat and Split nodes were nested and the deformable convolutions were
  regrouped so the model fits WebGPU limits. The weights are the same values, partly re-ordered.
`
const all = new Set(), todo = [...deps]
while (todo.length) { const d = todo.pop(); if (all.has(d) || !existsSync(`node_modules/${d}/package.json`)) continue; all.add(d); todo.push(...Object.keys(JSON.parse(readFileSync(`node_modules/${d}/package.json`, 'utf8')).dependencies ?? {})) }
for (const d of [...all].sort()) {
  const p = JSON.parse(readFileSync(`node_modules/${d}/package.json`, 'utf8')), f = readdirSync(`node_modules/${d}`).find((x) => /^(licen[cs]e|copying)/i.test(x))
  out += `\n\n${'='.repeat(70)}\n${d} ${p.version}, ${p.license ?? 'see text'}\n${typeof p.repository === 'string' ? p.repository : p.repository?.url ?? ''}\n${'='.repeat(70)}\n${f ? readFileSync(`node_modules/${d}/${f}`, 'utf8').trim() : 'No licence file in the package. See the repository above.'}\n`
}
writeFileSync('public/licenses.txt', out); console.log([...all].length, 'packages,', out.length, 'characters')
