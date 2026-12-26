# Testing

```
npm run typecheck    # crashes on Windows if the folder path is very long; use a short path
npm test             # 28 unit tests
npm run build
npm run test:e2e     # 20 browser tests against dist, on the CPU
npm run eval         # cutout quality on drawn scenes
npm run check:model  # rewritten model blocks against the originals
```

Browser tests use the installed Microsoft Edge; set `BROWSER_CHANNEL=chrome` for Chrome. The graphics processor is switched off by default. Set `TEST_GPU=1` to include the Precision model.

## Last results

26 December 2026, Windows 11, Edge 159, 8 CPU threads, Intel UHD graphics.

- Unit tests: 28 of 28 passed. Browser tests: 20 of 20 passed.
- Precision: the browser test passed on WebGPU in 28.5 s. It was not run again after later changes to edge refinement.
- Fast: 5 to 7 s for most images, including loading the model. 24 MP photo: 5.5 to 6.9 s, export 6.9 to 14.5 s.
- Not run: Safari, Firefox, any real phone.

## Cutout quality

Each scene is a drawn subject over a drawn backdrop at 960 × 960, so the exact transparency is known. The app sees only the flattened image, and the exported PNG's alpha is compared with the truth.

- **IoU**: overlap of subject areas, 1 is perfect
- **MAE**: mean alpha error over the image, 0 is perfect
- **Edge error**: mean alpha error within about 6 px of edges, 0 is perfect

| Scene | Mode | IoU | MAE | Edge error |
| --- | --- | --- | --- | --- |
| Person | Portrait | 0.999 | 0.0005 | 0.019 |
| Person, backdrop in skin tones | Portrait | 0.952 | 0.0113 | 0.078 |
| Fur | Portrait | 0.813 | 0.0411 | 0.361 |
| Bottle | Product | 1.000 | 0.0005 | 0.025 |
| White bottle on white | Product | 0.996 | 0.0015 | 0.068 |
| Ring with a hole | Product | 0.712 | 0.0776 | 0.201 |
| Two subjects | Multiple | 1.000 | 0.0011 | 0.025 |
| Logo on white | Artwork | 0.979 | 0.0039 | 0.033 |
| Line art | Artwork | 0.072 | 0.1598 | 0.294 |
| Line art, enclosed areas cleared | Artwork | 1.000 | 0.0000 | 0.001 |

The AI rows use the Fast model. What the weak rows mean: fur was cut off at the body outline, the ring's hole was kept, and the neck was lost against a similar backdrop. Line art scores low until you tap "Also clear enclosed areas", because the app keeps closed shapes unless told otherwise.

These are ten simple drawings, not photographs. They catch mistakes in the app; they do not predict quality on real photos and are not comparable with published benchmarks. Precision has not been measured on them.
