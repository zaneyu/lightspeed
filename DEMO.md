# Lightspeed: the 60-second table demo

The laptop sits on the table, facing the judges, about 1–2 m away. If nobody touches it for 45 s, the guided demo plays on a loop by itself (`G` starts it at any time, and any key takes over).

## Before judging

- [ ] Run `npm run dev` and open `http://localhost:5176/?source=camera` in Chrome. Use full screen (`F`), and turn the Wi-Fi off to prove it runs offline.
- [ ] Check the stats at the bottom right:
  - Depth should be ≥ 9 fps on WebGPU.
  - Depth noise should be ≤ 0.2 m/s. If it is higher, the room is too dark: add light.
  - A face at 0.5–1.5 m should give a sensible depth scale (open the panel with `C`).
- [ ] Use a plain wall behind you if you can. Glass, mirrors and screens confuse the depth model.
- [ ] Don't run Drift's WebGPU model on the same laptop, because both need the GPU.

## The script (one person at the table)

1. **Hook (5 s).** "We slowed the speed of light down to walking pace." Press `1` for real light, then `5`. Everything behind the judge drifts into the past.
2. **The reveal (15 s).** "Every pixel shows the room as it was when its light set off. The far wall is three seconds ago; your face is half a second ago. Wave."
   - Their hand reaches the screen before their arm.
   - Behind them, people walking past smear through time.
3. **Doppler (15 s).** "Lean in quickly." They turn blue and brighter; leaning back, they turn red and dimmer. "That's the real relativistic Doppler factor, √((1+β)/(1−β)), at a speed of light you could outrun."
4. **The flash (10 s).** Press `Space`. "That's a camera flash at 1.4 m/s. Watch it crawl out across the room and come back." Then press `S` and flash again: the real-light half lights up instantly, the slow half sweeps.
5. **Catch the photon (10 s).** A teammate stands 2 m back. The judge tries to high-five the teammate *on screen*. They can't: the teammate on screen is only where they were seconds ago.
6. **Close (5 s).** Press `T`. "Blue is light from now, red set off seconds ago. You're always seeing the past; we made it big enough to see."

## Likely questions

- **"Is the depth real?"** It's estimated by a neural network from one camera (Depth Anything V2), not measured. Your eyes set the scale: they're about 63 mm apart. Press `Z` to show the depth map.
- **"Is the colour real physics?"** The Doppler factor and beaming are exact for the motion we measure. The spectrum is a sketch, though: we treat each pixel as three wavelengths, and fold shifts past the visible band back in rather than letting them go invisible.
- **"What's left out?"** Aberration, the transverse Doppler effect and camera motion. Slow movement, under about 0.3 m/s, shows no colour, because the depth model jitters that much. All of this is in the README.
- **"Does anything go online?"** No. The models, the runtime and the video all stay on this laptop.
- **"What did AI do?"** Claude Code (Claude Opus 5.5) was the pair programmer for the code, shader and test room, all checked in the browser and on a real webcam.
- **"How did the idea come about?"** The "Out of sync" theme. Every pixel of a photo is out of sync with every other by exactly its distance, and we made that gap big enough to see.
