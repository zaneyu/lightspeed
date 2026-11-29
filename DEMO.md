# Lightspeed: the 60-second table demo

The laptop sits on the table, facing the judges, about 1–2 m away. If nobody touches it for 45 s, the guided demo plays on a loop by itself (`G` starts it at any time, and any key takes over).

Choose **Start the guided demo** or press `G` from the start screen to start the tour in a simulated room without a camera.

## Before judging

- Back of the room defaults to 3 m, tuned in the hall. If the far wall streaks magenta or black when someone leans in, press C and lower it; raise it if near people look flat.
- [ ] Record a 60–90 s clip in good light (QuickTime → New Movie Recording, 720p), and put it in `public/clips/` as a fallback. Open it with `?video=clips/demo.mp4`; `M` still toggles mirror.
- [ ] Run `npm run demo` (builds and serves `dist/` on port 4176), then open `http://localhost:4176/?source=camera` in Chrome. It does not open a browser automatically. Use full screen (`F`), and turn the Wi-Fi off to prove it runs offline.
- [ ] Keep the laptop plugged in. Re-check depth fps after 30 minutes to catch thermal throttling.
- [ ] Check the stats at the bottom right:
  - Depth should be ≥ 9 fps on WebGPU.
  - Depth noise should be ≤ 0.2 m/s. If it is higher, the room is too dark: add light.
  - A face at 0.5–1.5 m should give a sensible depth scale (open the panel with `C`).
- [ ] **Calibrate the field of view on the demo laptop (2 min, once).** The default of 66° is a guess.
  1. Sit with your eyes exactly 1.0 m from the webcam (use a tape measure), facing it squarely.
  2. Read the "Face … m away" line in the `C` panel.
  3. If it says *r* metres, the corrected field of view is `2·atan(tan(33°) · r / 1.0)`. For example, r = 0.90 gives 60°.
  4. From then on, open `?source=camera&fov=<that number>`.
  5. Check it again at 0.5 m.
  - After this the error is mostly the eye spacing: 63 mm is the adult average, and most adults fall within ±8%. Before calibration, expect ±15–20% in total.
  - Write the measured figure here: **FOV = __°, reading at 0.5 m = __ m, at 1.0 m = __ m.**
- [ ] **Bring light.** A desk lamp or a USB ring light pointed at the judge's side of the table, not at the screen. If there's nothing else, a full-white browser window at full brightness helps. Below ~20 camera fps (see `Memory` growing past 6 s), Doppler gets sluggish.
- [ ] Use a plain wall behind you if you can. Glass, mirrors and screens confuse the depth model.
- [ ] Don't run Drift's WebGPU model on the same laptop, because both need the GPU.

## The script (one person at the table)

1. **Hook (5 s).** "We slowed the speed of light down to walking pace." Press `1` for real light, then `5`. Everything behind the judge drifts into the past.
2. **The reveal (10 s).** "Every pixel shows the room as it was when its light set off. The far wall is three seconds ago; your face is half a second ago. Wave."
   - Their hand reaches the screen before their arm.
   - Behind them, people walking past smear through time.
3. **Doppler (10 s).** "Lean in quickly." They turn blue and brighter; leaning back, they turn red and dimmer.
   - It has to be brisk: towards or away faster than ~0.3 m/s. Slow leans show nothing, and judges will think it's broken.
   - Pushing an open hand quickly towards the lens and back works well.
   - Waving side to side gives no colour, which is correct: the Doppler effect here is only for motion along the line of sight. "That's the real relativistic Doppler factor, √((1+β)/(1−β)), at a speed of light you could outrun."
4. **The flash (7 s).** Press `Space`. "That's a camera flash at 1.4 m/s. Watch it crawl out across the room and come back." Then press `S` and flash again: the real-light half lights up instantly, the slow half sweeps.
5. **Catch the photon (6 s).** Press `N` to show where things are now. A teammate stands 2 m back. The judge tries to high-five the teammate *on screen*. They can't: the teammate on screen is only where they were seconds ago. The white outline shows the present position.
6. **Read the delay (5 s).** Press `T`. Point at a pixel: the time-map legend shows the age scale and the pointer readout gives that spot's approximate delay and depth. "Blue is light from now. Red set off seconds ago."
7. **Stop the world (5 s).** Press `P`. "Near things stop first; the far wall keeps moving for a few more seconds, because its light is still on its way." Press `P` again to resume.
8. **Outside view (7 s).** Press `O` to show the room as 3D points and `Shift+O` for full screen. Drag to rotate; press `Space` to send a flash shell from the camera marker. "This reprojects the depth we captured; it cannot reveal surfaces the camera never saw." Press `O` to leave. Flight stops in this view and remains stopped after leaving.
9. **Close (5 s).** "You're always seeing the past; we made it big enough to see."

The timed beats total about 60 seconds, plus pauses for the flash and outside-view rotation.

Optional flight beat: press `V`, then hold `I` or `L`. At walking-pace light, a stroll is relativistic: the room crowds ahead and shifts colour. `S` keeps the real-light half still. This is a traveller passing the laptop now, not a view from another position. Press `V` again to ease to rest.

Optional hands-free flash: `A` enables clap to flash and asks for the microphone. A sharp clap fires the flash and explains the sound/light delay for four seconds. Nothing is recorded or sent online. In a noisy hall, leave it off. Press `A` again to stop the microphone.

The guided demo (`G`) lasts about a minute and cycles through real light, slow light, a wave, Doppler, a flash, flight and the time map. Press `Escape` to stop it; other keys or clicks on another control take over.

## Likely questions

- **"Is the depth real?"** It's estimated by a neural network from one camera (Depth Anything V2), not measured. Your eyes set the scale: they're about 63 mm apart. Press `Z` to show the depth map.
- **"Is the colour real physics?"** The Doppler factor and beaming are exact for the motion we measure. The spectrum is a sketch, though: we treat each pixel as three wavelengths, and fold shifts past the visible band back in rather than letting them go invisible.
- **"Why did the fast hand double or break up?"** Each pixel finds its moment in the past with three refinement steps. A hand at about 1 m/s is moving at 0.7 of our slowed light speed, and three steps aren't enough to settle, so it can show up twice or break up. A full search of the history (issue #11) would fix it; we deferred it as too risky for the deadline.
- **"What does P do?"** It stops capturing new scene frames. Near things stop first; the far wall keeps moving for a few more seconds, because its light is still on its way. Press `P` again to resume.
- **"What does the time map show?"** Its legend maps colour to age; point at a pixel to see its approximate delay and depth. This readout hides after two seconds without pointer movement and during the guided tour.
- **"What's the outside view?"** `O` reprojects captured points in 3D; drag to rotate and `Shift+O` toggles full screen. It has no newly exposed surfaces. Flight pauses while the view is active and remains stopped when you leave.
- **"What's left out?"** Source motion is radial only. Fly adds traveller aberration and Doppler as they pass the laptop, but we cannot reconstruct the room from another position or outside the camera's view. Slow source movement, under about 0.3 m/s, shows no colour because of depth noise.
- **"Does anything go online?"** No. The models, the runtime and the video all stay on this laptop.
- **"What did AI do?"** Claude helped create the first version and now designs and reviews; Codex implements the changes and runs automated checks. Browser reviews are recorded in the PRs. Camera, lighting and phone measurements need humans.
- **"How did the idea come about?"** The "Out of sync" theme. Every pixel of a photo is out of sync with every other by exactly its distance, and we made that gap big enough to see.
