// Makes the home page demo from real app output (needs dist/ and WebGPU). Run: node scripts/make-samples.mjs
import { readFileSync, writeFileSync } from 'node:fs'
import { add, asFile, engineOf, idle, launch, open, save, serve } from '../e2e/lib.mjs'
const server = await serve(), browser = await launch(), png = readFileSync('public/sample.png')
const webp = (d) => d.getByText('WebP', { exact: true }).click()
const { page } = await open(browser, { quality: 'precision' })
await add(page, asFile('sample.png', png), 'enhance'); await idle(page)
writeFileSync('public/sample.webp', (await save(page, webp)).buffer)
await add(page, asFile('sample.png', png)); await idle(page)
console.log('Cutout by', await engineOf(page))
writeFileSync('public/sample-cutout.webp', (await save(page, webp)).buffer)
await browser.close(); await server.close(); process.exit(0)
