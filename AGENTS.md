# Lightspeed: guide for agents

Read this before changing anything. `README.md` is the human-facing pitch and setup. This file holds the conventions, the traps and the open work.

## What it is

A live camera where light travels at walking pace (1.4 m/s by default). Each pixel is shown as it was when its light left the scene (delay = depth / c), with relativistic Doppler colour from motion towards or away from the camera. It is a CamHack 2026 ("Out of sync") entry and runs fully offline in the browser.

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
| `src/synthetic.ts` | JS ray tracer for the test room: two clocks (near and far, 10 s per turn), a sphere swinging in depth (the Doppler showcase), a sideways sphere, a ring of 8. Renders to an `OffscreenCanvas` |
| `src/synthetic.worker.ts` | Runs the test room in a worker on a fixed 30 fps simulation clock; posts flipped `ImageBitmap`s plus exact depth |
| `src/face.ts` | MediaPipe BlazeFace (CPU, local files) → eye gap in pixels and an eyes-to-mouth box, for the depth auto-scale |
| `src/tour.ts` | The guided demo and attract loop: timed steps that drive the dial, toggles and flash, with camera and test-room wording |
| `DEMO.md` | The presenter's 60-second script and answers to likely judge questions |
| `index.html`, `src/style.css` | UI: start screen and HUD. The design language is true black with the spectrum gradient as the identity, a giant tabular speed readout, 44 px targets, `aria-pressed` toggles |
| `scripts/fetch-assets.mjs` | Fetches the offline assets (idempotent): ORT and MediaPipe wasm into `public/ort` and `public/mediapipe`, the depth model and `blaze_face_short_range.tflite` into `public/models` |

## Conventions that must stay consistent

1. **`k` means "frames ago".** `k = 0` is the newest frame, in layer `head`. Layer = `(head - k) mod layers`.
   Camera depth at colour-frame k is read from `max(k - L, 0)`, because it was stored later. L is the send→arrival EMA plus depth EMA group delay `(1-alpha)/alpha × acceptedDepthInterval`, divided by the video frame interval. The whole correction stays zero until two accepted samples; it resets on worker failure, clip wrap and reconnect. Stale epochs do not contribute. Test room and `?lag=0` use L=0. See #6 and the formula decision in #26.
2. **Orientation.** Colour frames are uploaded with `UNPACK_FLIP_Y`, so `uv.y = 0` is the bottom. Depth maps are uploaded **top row first, not flipped**, and `depthAt()` samples at `1 - uv.y`. The worker output, `DepthCalibrator` and `SyntheticScene.depth` all produce top-row-first arrays.
3. **Units.** Depth is in metres everywhere after `DepthCalibrator`. The worker emits relative disparity (bigger = nearer). Speeds are in m/s, and `invSpeed = 0` means real light.
4. **Sign.** Radial velocity and `beta` are **positive when receding**. `wavelengthScale(beta) > 1` means redshift.
5. **Matrices** are column-major (`Mat3`), the layout `uniformMatrix3fv(…, false, …)` expects.
6. **Shader colour maths is mirrored in `physics.ts`** (`spectralRgb`, `shiftedPrimaries`, `dopplerShift`, and `REST_INVERSE`, which is uploaded as `uRestInv`). If you change the fold, the primaries or the brightness handling in GLSL, change the TS and the tests too.
7. **Offline only.** `env.allowRemoteModels = false`, and the ORT `wasmPaths` point at `public/ort/`. Do not add CDN fetches: the venue Wi-Fi is unreliable and "no video leaves this laptop" is part of the pitch.
8. **Backpressure.** At most one depth inference is in flight (the `busy` flag in `startCamera`). Frames keep using the last depth map until a new one arrives.
9. **Depth is stored at scale 1.** The face auto-scale (`state.scale`) is applied in the shader as `uDepthScale`. Never bake it into stored depth, or every change of scale shows up as radial velocity across the whole picture (this happened, and the room flickered red and blue).
10. **Depth storage resolution.** With `EXT_color_buffer_float`, `pushFrame` upsamples each depth map to the colour resolution (`UPSAMPLE` shader, joint bilateral 4×4) into the history array. `uDepthTexel` still describes the model's texel size, which the velocity taps use. `?upsample=0` stores the raw low-resolution map instead.
11. **ImageBitmaps ignore `UNPACK_FLIP_Y`.** The test-room worker flips with `createImageBitmap(..., {imageOrientation: 'flipY'})` instead. The camera path uploads the `<video>` element, which does honour the flag.

## Physics in one paragraph

For each pixel, solve `k = z(k) / c / dt` by 3 fixed-point iterations: the light arriving now left the object when it was at distance `z`, which depends on when. Blend frames `floor(k)` and `floor(k)+1`. Velocity is `(depth(k) - depth(k+span)) / (span·dt)` over 0.35 s on the camera (0.2 s in the test room). It is the median of 5 taps 3 depth texels apart, so silhouettes of sideways motion don't count. A dead zone sits under it:
- camera: `max(0.12, 2 × measured median depth noise)`, capped at 0.6 m/s, raised per pixel to `2 × uNoise` where that pixel's depth chronically flickers;
- test room: 0.12 m/s.

Then:
- Doppler scale `s = sqrt((1+β)/(1−β))`, with β clamped to ±0.95.
- The colour is decomposed into primaries at 600/545/450 nm, each primary's wavelength is multiplied by `s`, then folded into 415–685 nm with `550 + 135·tanh((λ−550)/135)` so it never goes black.
- Recombine through the CIE 1931 fit to linear sRGB, rescale to the original luminance (capped at ×4), then multiply by beaming `(1/s)^1.5` and soft-clip.
- Light older than the buffer ("beyond the horizon") is desaturated and darkened.
- Flash: `sinceHit = flashAge − k·dt − z/c`. The pixel glows for `sinceHit` in [0, ~1 s] (decay constant 0.6 s), so the band appears at `2z/c`.

Camera depth pipeline (main.ts): worker disparity → `alignAffine` to the previous frame (cancels global flicker) → `DepthCalibrator(0.05)` → noise estimate → EMA (`DEPTH_SMOOTHING` 0.5) → half floats → `pushFrame`.

## Known issues and open work (pick from here)

Compare `?depthw=266`, `308` and `392` on the demo laptop with the same scene/lighting after warm-up. Record depth fps, depth-worker ms (bitmap draw/readback plus inference) and depth noise before choosing a non-default width. This comparison needs the demo laptop; no new measurements have been taken:

| Depth width | Depth fps | Depth-worker ms | Noise (m/s) |
| --- | --- | --- | --- |
| 266 | Pending | Pending | Pending |
| 308 | Pending | Pending | Pending |
| 392 (default) | Pending | Pending | Pending |

- **Tested on a real camera** on 28 Nov 2026: a MacBook webcam in Chrome with WebGPU. Results:
  - Depth ran at 9–12 fps; the camera gave only ~14 fps in dim indoor light, so the buffer held ~13 s.
  - Depth noise was 0.42 m/s before `alignAffine` and 0.13–0.16 m/s after.
  - Face auto-scale gave a plausible 0.35 m for a face leaning in to the laptop.
  - Good lighting at the venue raises the camera frame rate; check the stats.
- **Slow motion shows no Doppler**: anything slower than the dead zone (~0.3 m/s) stays its own colour. Lowering depth noise further (a better temporal filter, or a video depth model) is the lever.
- **Silhouettes of fast sideways motion** still pick up some colour fringing, because the median of five taps doesn't reject every edge.
- **The face scale assumes** 63 mm eyes and `CAMERA_HFOV` 66° (`?fov=` overrides). It hasn't been checked against a tape measure.
- **MediaPipe logs** `INFO: Created TensorFlow Lite XNNPACK delegate` as a console error. It is harmless.
- **Depth calibration sliders** (`C`) still set the near/far shape, and only the overall scale is automatic.
- **Motion limits:** source Doppler uses radial depth velocity, with no inferred transverse source motion. Fly adds traveller aberration and Doppler at the fixed camera position; moving-camera parallax and unrecorded directions are not reconstructed. Keep README and DEMO consistent with these limits.

## Roles and handoffs

- **Codex implements.** All code changes come from the teammate's Codex, as PRs. Claude sessions write no code, only docs.
- **Open `codex` issues come first.** Each one follows `.github/ISSUE_TEMPLATE/codex-handoff.md`: From, Priority (P1 demo-critical / P2 / P3), Goal, Context, Spec, Done when, Out of scope. Take P1 issues before P2, and don't start on work that has no issue.
- **Every PR is reviewed** by the "Lightspeed improvements" Claude session. It tags its findings BLOCKER, HIGH, MEDIUM or LOW. Fix every BLOCKER and HIGH before merging.
- **Checks before asking for review:**
  - `npm run typecheck`, `npm test` and `npm run build` all pass.
  - For any shader or UI change, add a screenshot of `?source=scene`.
  - Say plainly which steps need a real webcam or the demo laptop and weren't run.
- **Submissions close Sun 29 Nov 14:30.** After that, demo-critical fixes only.

## Rules for changes

- Keep `npm test` and `npm run typecheck` green. Add a test in `physics.test.ts` for any new pure maths.
- After any shader change, load `?source=scene`, check the console for `shader:` or `link:` errors, and take a screenshot. Errors are thrown from `compile()` and `program()` in `renderer.ts` and shown on the start screen.
- UI text: plain sentence case, no emoji, SVG icons only, every control keyboard-reachable with a `kbd` hint.
- Commit with a clear message. The repo is private in the `camhack-out-of-sync-2026` org.
