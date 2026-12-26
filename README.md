# CUTORA AI

Remove. Refine. Perfect. A background remover and image studio that runs entirely in the browser. No account, no upload server, no API key.

## Run it

Needs Node.js 22 or newer.

```
npm ci
npm run setup      # downloads the two AI models (about 115 MB), checks their SHA-256
npm run build
npm run preview    # http://localhost:4173
```

`npm run dev` starts the development server instead.

## Put it online (HTTPS)

`dist` is a static site of about 160 MB. No file is larger than 20 MB.

- **GitHub Pages:** in the repository, set Settings > Pages > Source to GitHub Actions. `.github/workflows/pages.yml` then builds and publishes every change to `main`. On a free plan the repository must be public.
- **Netlify, no Git:** run the commands above, sign in at app.netlify.com/drop and drag the `dist` folder in.
- **Netlify, Vercel or Cloudflare Pages with Git:** push this folder to a repository and import it. Build command `npm run setup && npm run build`, output `dist`. Settings for Netlify and Vercel are in `netlify.toml` and `vercel.json`; response headers for Netlify and Cloudflare are in `public/_headers`.

Check your host's current file, bandwidth and commercial-use limits. HTTPS is required: over plain HTTP from another device, offline use and multi-threading do not work.

### Install on an iPhone

Open the HTTPS address in Safari, tap Share, then Add to Home Screen, then Add. Open it from the new icon and process one image while online; after that it works offline.

## Features

- Import by file, camera, drag and drop or paste: PNG, JPG, WebP, HEIC, AVIF, BMP, TIFF
- Removal modes: Automatic, Portrait, Product, Artwork, Multiple, Precision
- Brush (erase, restore, magic), area select, subject picker, edge controls, edge colour removal, undo and redo
- Crop, rotate, mirror, resize; compare by slider, side by side or hold
- Backgrounds: colour, gradient, four drawn scenes, your own photo, shadow
- Enhancement with classic adjustments, print canvases with margins, alignment, outline and DPI tag
- PNG, JPG and WebP export, checked after writing; batch processing with ZIP
- Projects saved in the browser, with backup files
- Dark and light theme, keyboard shortcuts, installable, works offline

Not included: AI upscaling, AI face restoration, AI-generated backgrounds, tap-to-select by AI, cloud sync. Enlarging is interpolation and is labelled as such.

## How it works

| Decision | Reason |
| --- | --- |
| Everything in the browser | Images never leave the device, and there is no server to pay for |
| React, TypeScript, Vite; ONNX Runtime Web | Small static build; the runtime supports CPU threads and WebGPU |
| Workers for AI and pixels | The page stays responsive; Cancel ends the worker, so it really stops |
| Own PNG reader and writer | Canvas changes colours under partial transparency and has size limits on iOS |
| Artwork mode uses no AI | A flood fill from the border keeps enclosed white, text and thin lines exact |
| Models split into parts of up to 20 MB | Fits static hosts' per-file limits; each part is hash-checked and cached |

Models, licences and the model changes are described in [docs/MODELS.md](docs/MODELS.md). Tests and quality measurements are in [docs/TESTING.md](docs/TESTING.md).

## Privacy

Images are processed in memory. If autosave is on, projects are kept in this browser's storage until you delete them or clear site data; some browsers also clear it after long disuse. A security policy (`connect-src 'self'`) blocks the page from sending data to other servers. Camera and GPS metadata is left out of exports unless you choose to keep it. Your hosting provider can still log ordinary page requests.

## Costs

No per-image cost. You pay only for hosting. First use downloads about 19 MB per visitor (Fast) or 137 MB (Precision), so bandwidth is the figure to watch.

## Known limits

- **Not tested on a real iPhone or in Safari.** The iPhone tests use Edge with an iPhone 14 screen size.
- Fast is weak on fur and fine hair, and keeps the inside of holes such as rings and handles. Use Precision, or the Magic brush.
- Precision needs WebGPU with 16-bit floats. It took about 29 seconds per image on Intel UHD graphics. Automatic avoids it on Intel graphics and phones.
- HEIC, AVIF, BMP and TIFF import have code paths but no automated browser test.
- Colours are converted to sRGB at 8 bits per channel. CMYK and 16-bit output are not supported.
- Limits: 100 MP import and 140 MP export on computers, 50 MP each on phones. Above that the app refuses instead of shrinking silently.
