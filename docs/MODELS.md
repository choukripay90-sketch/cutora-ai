# Models and licences

This is a summary of published licences, not legal advice.

| Model | Use | Size | Licence | Source |
| --- | --- | --- | --- | --- |
| U-2-Netp | Fast | 4.4 MB | Apache-2.0 | [BritishWerewolf/U-2-Netp](https://huggingface.co/BritishWerewolf/U-2-Netp) |
| BiRefNet-lite, 16-bit | Precision | 110 MB | MIT | [onnx-community/BiRefNet_lite-ONNX](https://huggingface.co/onnx-community/BiRefNet_lite-ONNX) |

Revisions are pinned in `scripts/setup-assets.mjs`. Licence texts of all shipped packages are in `public/licenses.txt`, rebuilt with `node scripts/make-licenses.mjs`. The HEIC decoder (`heic-to`) is LGPL-3.0 and is loaded as a separate file.

## Considered and not used

| Model | Reason |
| --- | --- |
| RMBG 1.4 and 2.0 | Licence does not freely allow commercial use |
| IS-Net | Two ONNX copies carry conflicting licence tags (AGPL-3.0 and Apache-2.0) |
| MODNet (portraits), SlimSAM (tap to select), Real-ESRGAN (upscaling) | Left out to keep downloads to the essentials |

## Changes made to BiRefNet-lite

The published file did not run in a browser: some shaders needed 17 storage buffers where 16 are allowed, and some 7×7 deformable convolutions created intermediate tensors of about 410 MB. `npm run setup` rewrites the graph:

1. `narrow-graph.mjs` nests wide Concat and Split nodes. The result is identical by construction.
2. `slim-deform.mjs` computes each deformable convolution in groups of kernel points, with 32-bit coordinates.

`npm run check:model` runs four of the 20 rewritten blocks against the originals on the same random input. Relative RMS difference: 0.03% to 0.09%. The complete original model could not be run in the browser, so there is no whole-model comparison.

On the CPU the model exceeds WebAssembly's 4 GB memory limit, so it runs on WebGPU only.

## Phone memory

Automatic never uses the large model on phones. Safari ends pages that use too much memory; related reports: [WebKit 304810](https://bugs.webkit.org/show_bug.cgi?id=304810), [WebKit 275958](https://bugs.webkit.org/show_bug.cgi?id=275958), [WebKit 300782](https://bugs.webkit.org/show_bug.cgi?id=300782), [Apple forum thread 823061](https://developer.apple.com/forums/thread/823061).
