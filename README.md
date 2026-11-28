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

Choose **Use the camera**, or **Use the test room** for a ray-traced room with exact depth that needs no camera. `?source=scene` or `?source=camera` in the URL skips the start screen.

`npm test` runs the physics unit tests. `npm run build` writes a static site to `dist/`.

## Controls

| Key | Action |
| --- | --- |
| `1`–`5` | Real light, Cheetah (30 m/s), Usain Bolt (10.4), Jogging (3), Walking (1.4) |
| `←` `→` | Nudge the speed |
| `D` | Doppler colour on/off |
| `S` | Split screen: real light on the left, slow light on the right |
| `T` | Time map: colour each pixel by how old its light is |
| `Z` | Show the depth map |
| `M` | Mirror |
| `C` | Depth calibration (nearest thing, back of the room) |
| `F` | Full screen |
| `H` | Hide the controls |

## How it works

1. **Memory.** The last 6 seconds of camera frames go into a ring buffer on the GPU (a `TEXTURE_2D_ARRAY` of colour frames plus a matching stack of depth maps).
2. **Depth.** [Depth Anything V2 Small](https://huggingface.co/onnx-community/depth-anything-v2-small) runs in a Web Worker via Transformers.js, on WebGPU where available. Its relative disparity is mapped to metres with a robust 2–98% percentile range, smoothed over time, and stretched between the calibration distances.
3. **Retarded time.** For each pixel the shader solves *t = z(t) / c*: the light reaching you now left the object when it was at distance *z*, and *z* depends on when. Three fixed-point iterations, then it blends the two nearest stored frames.
4. **Doppler.** The radial velocity comes from that pixel's depth history: a median of five samples rejects the depth jumps at the silhouettes of things moving sideways. The wavelength scale is √((1+β)/(1−β)). Each pixel's colour is split into three primaries (600, 545 and 450 nm). The primaries are shifted, folded smoothly back into the visible band, converted back to RGB through the CIE 1931 observer, and brightened or dimmed by relativistic beaming.
5. **Horizon.** Light older than 6 seconds hasn't been recorded yet, so those parts of the picture are shown faded.

## Honest limits

- **Depth is estimated, not measured.** A monocular model gives relative depth. The calibration sliders set the scale, so "the back wall is 2.7 s in the past" is only as right as those two numbers.
- **The colour is a sketch of the spectrum.** The Doppler factor is exact, but real spectra aren't three spikes. Shifts beyond the visible range are folded back into deep violet and deep red rather than going invisible, as they really would.
- **Only radial motion is modelled.** Aberration and the transverse Doppler effect are left out. The camera is assumed to be still.
- **Prior art.** Depth-driven time-displacement effects exist in video editors (for example After Effects' Time Displacement). MIT Game Lab's *A Slower Speed of Light* is a game about a slowed speed of light. Lightspeed differs by doing it live, on a real camera feed, with a continuously variable *c* and Doppler colour from measured motion.

## AI use

Built with Claude Code (Claude Opus 5.5) as a pair programmer: code, shader and test room written in collaboration, then checked in the browser.
