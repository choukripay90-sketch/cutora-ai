// Renders the app icons and the original sample illustration (made for CUTORA AI, no third-party art).
import { readFileSync } from 'node:fs'
import { chromium } from 'playwright-core'
const b = await chromium.launch({ channel: process.env.BROWSER_CHANNEL ?? 'msedge' }), p = await b.newPage()
const icon = readFileSync('public/icons/icon.svg', 'utf8')
async function shot(svg, w, h, path, transparent = true) {
  await p.setViewportSize({ width: w, height: h })
  await p.setContent(`<style>*{margin:0}svg{display:block;width:${w}px;height:${h}px}body{background:transparent}</style>${svg}`)
  await p.screenshot({ path, omitBackground: transparent })
}
const square = icon.replace('rx="15"', '')
await shot(icon, 192, 192, 'public/icons/icon-192.png'); await shot(icon, 512, 512, 'public/icons/icon-512.png')
await shot(square, 180, 180, 'public/icons/apple-touch-icon.png', false)
await shot(square.replace(/(<path|<circle)/, '<g transform="translate(8 8) scale(.75)">$1').replace('</svg>', '</g></svg>'), 512, 512, 'public/icons/maskable-512.png', false)

const spine = (x, y, a, l) => `<path d="M${x} ${y}l${Math.cos(a) * l} ${Math.sin(a) * l}"/>`
let spines = ''
const lobe = (cx, cy, rx, ry, n) => { for (let i = 0; i < n; i++) { const a = -Math.PI * (0.02 + 0.96 * (i / (n - 1))) ; spines += spine(cx + rx * Math.cos(a), cy + ry * Math.sin(a), a, 26) + spine(cx + rx * Math.cos(a + .03), cy + ry * Math.sin(a + .03), a + .5, 18) } }
lobe(600, 560, 150, 300, 30); lobe(385, 560, 72, 120, 14); lobe(822, 500, 78, 135, 15)
const ribs = (cx, top, bottom, rx) => [-.66, -.33, 0, .33, .66].map((k) => `<path d="M${cx + rx * k * .55} ${top + 20}Q${cx + rx * k * 1.25} ${(top + bottom) / 2} ${cx + rx * k} ${bottom}"/>`).join('')
const art = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 1200"><defs>
<linearGradient id="w" x2=".3" y2="1"><stop stop-color="#f3b36b"/><stop offset="1" stop-color="#dd7d5b"/></linearGradient>
<linearGradient id="f" x2="0" y2="1"><stop stop-color="#b9583f"/><stop offset="1" stop-color="#d07a58"/></linearGradient>
<linearGradient id="g"><stop stop-color="#1c5b46"/><stop offset=".35" stop-color="#3f9a72"/><stop offset="1" stop-color="#123f35"/></linearGradient>
<linearGradient id="p"><stop stop-color="#d9d4ee"/><stop offset=".3" stop-color="#fbfaff"/><stop offset="1" stop-color="#8f86bd"/></linearGradient>
<radialGradient id="s"><stop stop-color="#3a1510" stop-opacity=".6"/><stop offset="1" stop-color="#3a1510" stop-opacity="0"/></radialGradient></defs>
<path fill="url(#w)" d="M0 0h1200v1200H0z"/><circle cx="930" cy="250" r="150" fill="#ffd9a0" opacity=".55"/><path fill="url(#f)" d="M0 900h1200v300H0z"/>
<ellipse cx="660" cy="1062" rx="370" ry="58" fill="url(#s)"/>
<g stroke="#f7e9c8" stroke-width="3.500" stroke-linecap="round">${spines}</g>
<path d="M313 560a72 120 0 0 1 144 0v70q0 20 20 20h30v88h-80q-114 0-114-108z" fill="url(#g)"/><path d="M744 500a78 135 0 0 1 156 0v90q0 120-130 120h-60v-88h20q14 0 14-14z" fill="url(#g)"/>
<path d="M450 560a150 300 0 0 1 300 0v260H450z" fill="url(#g)"/>
<g fill="none" stroke="#0f3a30" stroke-width="7" opacity=".55" stroke-linecap="round">${ribs(600, 275, 800, 150)}${ribs(385, 450, 620, 70)}${ribs(822, 372, 600, 76)}</g>
<g transform="translate(600 268)">${[0, 60, 120, 180, 240, 300].map((a) => `<ellipse rx="22" ry="46" cy="-34" transform="rotate(${a})" fill="${a % 120 ? '#ff7fa8' : '#ff9dbd'}"/>`).join('')}<circle r="17" fill="#ffd45e"/></g>
<path d="M392 800h416l-46 230q-6 32-40 32H478q-34 0-40-32z" fill="url(#p)"/><rect x="368" y="764" width="464" height="78" rx="20" fill="url(#p)"/><path d="M386 842h428l-4 20H390z" fill="#5d5590" opacity=".35"/>
<path d="M420 930l45 42 45-42 45 42 45-42 45 42 45-42 45 42 45-42" fill="none" stroke="#7341e6" stroke-width="15" stroke-linejoin="round"/></svg>`
await shot(art, 1200, 1200, 'public/sample.png', false)
await b.close()