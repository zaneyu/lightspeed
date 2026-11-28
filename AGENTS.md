# Lightspeed: guide for agents

Read this before changing anything. `README.md` is the human-facing pitch and setup. This file holds the conventions, the traps and the open work.

## What it is

A live camera where light travels at ~3 m/s. Each pixel is shown as it was when its light left the scene (delay = depth / c), with relativistic Doppler colour from motion towards or away from the camera. It is a CamHack 2026 ("Out of sync") entry and runs fully offline in the browser.

## Commands

```bash
npm ci
npm run assets      # REQUIRED once: copies ORT wasm to public/ort, downloads the model to public/models (both gitignored)
npm run dev         # http://localhost:5176  (strictPort; if "Found another Vite dev process", one is already running)
npm test            # vitest: physics.test.ts
npm run typecheck
npm run build       # typecheck + vite build -> dist/ (~100 MB, includes model)
```

- **Verify without a camera:** open `http://localhost:5176/?source=scene` (the ray-traced test room with exact depth). `?source=camera` skips the start screen for the camera.
- **Verify the depth worker on its own:** create `new Worker(new URL('/src/depth.worker.ts', location.href), {type:'module'})` in the page console, send `{type:'init', base: location.origin + '/', width: 392, height: 224}`, wait for `ready`, then post a 392×224 `ImageBitmap` as `{type:'frame', bitmap}`. Expect `ready:webgpu`, then a `depth` message with values ≈2–3. The first inference takes ~2 s for warm-up.

## Files

| File | Role |
| --- | --- |
| `src/main.ts` | Wiring: start screen, the camera and test-room sources, controls, keyboard shortcuts, render loop, status and stats text |
| `src/renderer.ts` | WebGL2: GPU ring buffer (`TEXTURE_2D_ARRAY` colour plus R16F depth) and the main fragment shader (retarded time, Doppler, time map, split, mirror) |
| `src/depth.worker.ts` | Depth Anything V2 Small via `@huggingface/transformers` in a worker, on WebGPU, falling back to wasm |
| `src/physics.ts` | Pure maths: speed dial mapping, Doppler, CIE colour, matrices, depth calibration, half floats, caption text. **CPU mirror of the shader colour maths.** |
| `src/physics.test.ts` | Unit tests for `physics.ts` |
| `src/synthetic.ts` | JS ray tracer for the test room: two clocks (near and far, 10 s per turn), a sphere swinging in depth (the Doppler showcase), a sideways sphere, a ring of 8 |
| `index.html`, `src/style.css` | UI: start screen and HUD. The design language is true black with the spectrum gradient as the identity, a giant tabular speed readout, 44 px targets, `aria-pressed` toggles |
| `scripts/fetch-assets.mjs` | Fetches the offline assets (idempotent) |

## Conventions that must stay consistent

1. **`k` means "frames ago".** `k = 0` is the newest frame, in layer `head`. Layer = `(head - k) mod layers`.
2. **Orientation.** Colour frames are uploaded with `UNPACK_FLIP_Y`, so `uv.y = 0` is the bottom. Depth maps are uploaded **top row first, not flipped**, and `depthAt()` samples at `1 - uv.y`. The worker output, `DepthCalibrator` and `SyntheticScene.depth` all produce top-row-first arrays.
3. **Units.** Depth is in metres everywhere after `DepthCalibrator`. The worker emits relative disparity (bigger = nearer). Speeds are in m/s, and `invSpeed = 0` means real light.
4. **Sign.** Radial velocity and `beta` are **positive when receding**. `wavelengthScale(beta) > 1` means redshift.
5. **Matrices** are column-major (`Mat3`), the layout `uniformMatrix3fv(…, false, …)` expects.
6. **Shader colour maths is mirrored in `physics.ts`** (`spectralRgb`, `shiftedPrimaries`, `dopplerShift`, and `REST_INVERSE`, which is uploaded as `uRestInv`). If you change the fold, the primaries or the brightness handling in GLSL, change the TS and the tests too.
7. **Offline only.** `env.allowRemoteModels = false`, and the ORT `wasmPaths` point at `public/ort/`. Do not add CDN fetches: the venue Wi-Fi is unreliable and "no video leaves this laptop" is part of the pitch.
8. **Backpressure.** At most one depth inference is in flight (the `busy` flag in `startCamera`). Frames keep using the last depth map until a new one arrives.

## Physics in one paragraph

For each pixel, solve `k = z(k) / c / dt` by 3 fixed-point iterations: the light arriving now left the object when it was at distance `z`, which depends on when. Blend frames `floor(k)` and `floor(k)+1`. Velocity is `(depth(k) - depth(k+span)) / (span·dt)` over ~0.2 s, taking the median of 5 taps 3 depth texels apart so that silhouettes of sideways motion don't count, with a 0.12 m/s dead zone. Then:
- Doppler scale `s = sqrt((1+β)/(1−β))`, with β clamped to ±0.95.
- The colour is decomposed into primaries at 600/545/450 nm, each primary's wavelength is multiplied by `s`, then folded into 415–685 nm with `550 + 135·tanh((λ−550)/135)` so it never goes black.
- Recombine through the CIE 1931 fit to linear sRGB, rescale to the original luminance (capped at ×4), then multiply by beaming `(1/s)^1.5` and soft-clip.
- Light older than the buffer ("beyond the horizon") is desaturated and darkened.

## Known issues and open work (pick from here)

- **Camera mode is untested end to end.** It was only checked in a pane without a camera. First job on a real laptop: run `?source=camera` and check orientation (mirror on by default), depth fps in the stats, and that the caption's "back of the room" distance is sensible.
- **Jagged edges on fast sideways motion** at low c: the depth map is low resolution (192×108 test room, 392×~224 camera) and LINEAR filtering doesn't hide the staircase. Ideas: a joint bilateral upsample of depth guided by the colour frame, or a higher depth resolution on WebGPU.
- **Test room cost:** ~29 ms per frame on the main thread (480×270 colour + 192×108 depth rays). Moving `SyntheticScene` to a worker or OffscreenCanvas would free the main thread.
- **Depth calibration is manual** (the `C` panel). An auto-calibration from a known object, such as a face at an assumed width, would make the "seconds in the past" caption more honest.
- **Depth flicker** from the monocular model: the EMA in `main.ts` (`smoothInto`, alpha 0.6) and `DepthCalibrator.smoothing` trade lag against stability. The Doppler dead zone (0.12 m/s) hides most of it.
- **Not modelled:** aberration, the transverse Doppler effect, camera motion. These are listed in the README as honest limits; keep them there if you add any.

## Rules for changes

- Keep `npm test` and `npm run typecheck` green. Add a test in `physics.test.ts` for any new pure maths.
- After any shader change, load `?source=scene`, check the console for `shader:` or `link:` errors, and take a screenshot. Errors are thrown from `compile()` and `program()` in `renderer.ts` and shown on the start screen.
- UI text: plain sentence case, no emoji, SVG icons only, every control keyboard-reachable with a `kbd` hint.
- Commit with a clear message. The repo is private in the `camhack-out-of-sync-2026` org.
