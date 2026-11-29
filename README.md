# Lightspeed

A live camera in which light travels at walking pace.

Each pixel shows the room as it was when its light set off, so far things are seconds in the past while near things are almost current. Anything moving towards you is shown bluer and anything moving away redder, using the relativistic Doppler factor at your chosen speed of light. Turn the dial from 0.5 m/s up to the real 299,792,458 m/s and watch the past catch up.

Everything runs locally in the browser. The depth model and its runtime are served from this folder, so it works offline and no video leaves the laptop.

## Run it

Requires Node 22.12 or newer and a browser with WebGL2. WebGPU is optional; the depth model falls back to the CPU without it.

```bash
npm ci
npm run assets   # one-time: copies the ONNX runtime, downloads the depth model (~50 MB)
npm run dev      # http://localhost:5176
```

Choose **Start the guided demo** or press `G` to see the effect in a simulated room without a camera. Choose **Use the camera** for the live view or **Use the test room** to explore on your own. `?source=scene` or `?source=camera` in the URL skips the start screen. `?fov=70` sets the webcam's horizontal field of view (default 66°, about right for a MacBook). `?upsample=0` turns off the edge-preserving depth upsample for comparison.

The 60-second table demo is in [DEMO.md](DEMO.md).

### URL options

| Option | Effect |
| --- | --- |
| `?source=scene` | Start the test room without a camera |
| `?source=camera` | Start the webcam |
| `?video=clips/demo.mp4` | Loop a locally served recording from `public/clips/` through the camera pipeline; mirror starts off, and `M` still toggles it |
| `?fov=70` | Set the horizontal field of view used for face scaling |
| `?upsample=0` | Disable the colour-guided depth upsample |
| `?lag=0` | Disable camera depth/colour timing alignment for comparison; the test room always uses zero correction |
| `?gate=1` | Try the experimental colour-change velocity gate (linear-RGB thresholds 0.10/0.25). Off by default; no visible benefit in the test-room review. `?gate=0` explicitly disables it |
| `?depthw=308` | Depth-model input width, rounded to 14-pixel patches and clamped to 182–518; default 392. Camera stats show depth-worker ms (EMA; draw/readback plus inference) |

Recorded video takes precedence over `?source=`. Its history and depth/noise state reset at each loop seam, so the horizon refills rather than joining the end of the recording to its beginning. Clips stay local and are not committed to the repo.

`npm test` runs the unit tests. `npm run build` writes a static site to `dist/`.

### How to check it works

Run `npm run smoke`. PASS means it prints `Freeze pixels passed` and a `Smoke passed` line confirming the camera stage (depth online and freeze/unfreeze with `P`) and the guided tour stage (completed with 2 flashes), exits with code 0, and reports no shader, link, or uncaught browser errors. It builds the site, serves it with Vite preview on a free local port, and exercises the camera and test room in headless Chromium with software WebGL. It has no command-line options. Install Chromium once with `npx playwright install chromium`.

## Controls

| Key | Action |
| --- | --- |
| `Space`, click **Fire a flash**, or click the picture | Fire a flash of slow light from the camera |
| `A`, click **Clap to flash** | Toggle clap to flash (off by default). Requests a microphone only when enabled; audio stays local and tracks stop when disabled |
| `G`, click **Guided demo** | Start or stop the guided demo (about a minute). It also starts by itself, on a loop, after 45 s with nobody touching the laptop. During the tour, `Escape` stops it; other keys or clicks on another control take over |
| `1`–`5`, click a speed preset | Real light, Cheetah (30 m/s), Usain Bolt (10.4), Jogging (3), Walking (1.4) |
| `←` `→`, move the speed dial | Nudge the speed with the arrows; drag the dial to set it directly |
| `D`, click **Doppler colour** | Toggle Doppler colour |
| `P` | Stop or resume the scene. Stopping freezes new scene frames; near things stop first, while the far wall keeps moving for a few more seconds because its light is still on its way |
| `S`, click **Compare with real light** | Split screen: real light on the left, slow light on the right |
| `T`, click **Show how old each pixel is** | Show the time map. Its colour legend gives the age scale; move the pointer over a pixel to read its approximate light delay and depth |
| `Z`, click **Show depth** | Show the depth map |
| `M`, click **Mirror** | Toggle the mirrored view |
| `N`, click **Show now** | Outline the newest depth over the delayed picture |
| `V`, click **Fly** | Start flight at 0.7 m/s forward; turning it off eases to rest over 1 s |
| `O`, click **Outside view** | Show the room as 3D points with a camera marker and outgoing flash shell. Drag to rotate; the view swings again after 5 s. Flight stops while outside view is on and stays stopped on exit |
| `Shift+O` | Toggle a full-screen outside view |
| `I` `K` `J` `L` | While flying, accelerate forward/back/left/right at 0.5 m/s²; forward speed is capped at 0.6c and sideways at 0.35c. They are ignored while outside view is active |
| `C`, click **Calibrate depth** | Show depth calibration: nearest thing, back of the room, and face-based scale |
| `F`, click **Full screen** | Toggle full screen |
| `H`, click **Hide controls** | Hide or show the controls |

The start-screen buttons choose the camera or test room. The calibration panel has near/far range sliders and a face-scale checkbox. In outside view, drag the point cloud to rotate it. In time-map mode, move the pointer over the image for the pixel delay readout.

## How it works

1. **Memory.** The last 6 seconds of camera frames go into a ring buffer on the GPU (a `TEXTURE_2D_ARRAY` of colour frames plus a matching stack of depth maps).
2. **Depth.** [Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small) runs in a Web Worker via Transformers.js, on WebGPU where available. Steps:
   - Each frame's relative disparity is first aligned to the previous frame by a robust least-squares fit of scale and offset, which cancels the model's whole-frame flicker.
   - It is then mapped to metres with a slowly tracked 2–98% percentile range, stretched between the calibration distances.
   - The overall scale is set from your face: eyes about 63 mm apart, seen N pixels apart by a camera of known field of view, are a known distance away ([MediaPipe BlazeFace](https://ai.google.dev/edge/mediapipe/solutions/vision/face_detector), served locally).
   - The scale is applied in the shader, so adjusting it never looks like motion.
   - On the GPU, the low-resolution depth map is upsampled to the colour resolution with a joint bilateral filter guided by the colour frame, so depth edges follow real edges instead of a staircase.
3. **Retarded time.** For each pixel the shader makes three fixed-point updates for *t = z(t) / c*: the light reaching you now left the object when it was at distance *z*, and *z* depends on when. It then blends the two nearest stored frames. At the 0.5 m/s end of the dial, the animated objects can move faster than light, so this approximation cannot converge reliably for them.
4. **Doppler.** The radial velocity comes from that pixel's depth history over 0.35 s. A median of five samples rejects the depth jumps at the silhouettes of things moving sideways. Speeds below a dead zone count as noise. The dead zone is set from the depth noise measured live (shown in the stats), and it rises locally where a pixel's depth keeps flickering. The wavelength scale is √((1+β)/(1−β)). Each pixel's colour is split into three primaries (600, 545 and 450 nm). The primaries are shifted, folded smoothly back into the visible band, converted back to RGB through the CIE 1931 observer, and brightened or dimmed by relativistic beaming.
5. **Horizon.** The buffer holds 180 frames: 6 seconds at 30 fps, longer for a slower webcam. Light older than that hasn't been recorded, so those parts of the picture are shown faded.
6. **Flash.** A pulse of light leaves the camera. It reaches a surface at distance *z* after *z/c*, and you see that moment once its light has come back, after *2z/c*. The lit band therefore crawls out across the room at *c/2*. In the split screen, the real-light half lights up all at once.
7. **Fly.** Inverse aberration maps the traveller's display direction back to a camera ray. The traveller's frequency ratio multiplies the source Doppler factor; the existing spectral approximation and beaming exponent remain. Directions the camera never captured have a faint hatched background. This is what a traveller passing the laptop at this speed sees at that moment; we can't show the room from other places. The retarded-time history stays at the camera's position. The direction/frequency transformation follows [Einstein (1905), §7](https://courses.physics.illinois.edu/phys225/sp2024/Einstein1905.pdf), using vectors toward the source, opposite photon propagation. The `D` toggle disables colour shifts but leaves aberration on.

## Honest limits

- **Depth is estimated, not measured.** A monocular model gives relative depth.
  - The face sets the absolute scale, assuming 63 mm between the eyes (adults vary by about ±6%) and the webcam's field of view (`?fov=`). A turned head reads as further away.
  - The sliders set the shape, so "the back wall is 2.7 s in the past" is an estimate, good to perhaps 10–20%.
- **Slow motion is hidden.** Movement towards or away from the camera slower than the dead zone (about 0.3 m/s in our tests) shows no Doppler colour, because the depth model's jitter is that large.
- **Fast motion can break up.** With light at walking pace, a fast-moving hand can appear doubled or briefly vanish. Each pixel finds its emission time with three refinement steps starting from today's depth; at speeds near the slowed light speed they don't settle, and they miss a hand that has already left the pixel. A first-root retarded-time march (#11) would fix this; it is designed but deferred until after the hackathon. For the judge answer, [see DEMO.md](DEMO.md).
- **Outside view reprojects visible points.** It uses the same estimated depth and delayed colour; newly exposed areas stay empty, and depth discontinuities are dropped rather than filled with invented surfaces.
- **The colour is a sketch of the spectrum.** The Doppler factor is exact, but real spectra aren't three spikes. Shifts beyond the visible range are folded back into deep violet and deep red rather than going invisible, as they really would.
- **Source motion is radial only.** We do not infer transverse source velocities or reconstruct a moving camera's position. Fly adds the traveller's aberration and Doppler at the camera's position; it cannot synthesize parallax or directions outside the recorded view.
- **Prior art.** Depth-driven time-displacement effects exist in video editors (for example After Effects' Time Displacement). MIT Game Lab's *A Slower Speed of Light* is a game about a slowed speed of light. Lightspeed differs by doing it live, on a real camera feed, with a continuously variable *c* and Doppler colour from measured motion.

## AI use

Claude Code helped create the initial code, shader and test room. The current workflow uses Claude sessions for design and review and Codex for implementation and automated checks. Independent browser observations are recorded in PR reviews; camera and phone checks still need humans.
