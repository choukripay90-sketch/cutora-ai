import react from '@vitejs/plugin-react'
import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join, relative } from 'node:path'
import { defineConfig, type Plugin } from 'vite'

const isolation = { 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' }
// connect-src 'self' means the page cannot send an image to any other server.
const CSP = "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; connect-src 'self' blob: data:; img-src 'self' blob: data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; object-src 'none'; base-uri 'self'; form-action 'none'"

function shell(): Plugin {
  let out = ''
  return {
    name: 'cutora-shell', apply: 'build',
    configResolved(c) { out = join(c.root, c.build.outDir) },
    transformIndexHtml: { order: 'post', handler: (h) => h.replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<meta http-equiv="Content-Security-Policy" content="${CSP}">`) },
    closeBundle() {
      const files: string[] = []
      const walk = (d: string) => readdirSync(d).forEach((f) => { const p = join(d, f); if (statSync(p).isDirectory()) walk(p); else files.push(relative(out, p).replaceAll('\\', '/')) })
      walk(out)
      // Engine binaries, the large HEIC decoder and host config files are not part of the shell.
      const list = files.filter((f) => !/^(engine\/.*(bin|json)$|_headers|sw\.js|licenses)/.test(f) && f !== 'index.html' && !f.endsWith('.map') && statSync(join(out, f)).size < 1_500_000).sort()
      const id = createHash('sha256').update(list.join() + readFileSync(join(out, 'index.html'))).digest('hex').slice(0, 10)
      writeFileSync(join(out, 'sw.js'), readFileSync('scripts/sw.template.js', 'utf8').replace('__BUILD__', id).replace('__FILES__', JSON.stringify(['./', ...list])))
    },
  }
}

export default defineConfig({
  base: './',
  plugins: [react(), shell()],
  // Use the ONNX Runtime build that loads its binary from our own /engine folder.
  resolve: { conditions: ['onnxruntime-web-use-extern-wasm', 'module', 'browser', 'development|production'] },
  worker: { format: 'es' },
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { headers: isolation, port: 5173 },
  preview: { headers: isolation, port: 4173 },
})