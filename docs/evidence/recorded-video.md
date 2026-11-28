# Recorded-video fallback verification

28 November 2026, Chrome 157 on an Apple M5 Pro.

## Local clip

An eight-second 640 × 360 H.264 MP4 was generated with FFmpeg's synthetic `testsrc`, 30 fps, yuv420p, no audio. It is a test pattern, not webcam or physical-depth evidence. The local file lives in ignored `public/clips/synthetic-loop-test.mp4`.

Opened `http://localhost:5176/?video=clips/synthetic-loop-test.mp4`:

- The file played automatically, with mirror initially off. The `M` key toggled it on and off.
- The depth model loaded from local assets and reported WebGPU, about 29–31 depth fps and 118–120 picture fps in the sampled UI readings.
- The status read `Playing synthetic-loop-test.mp4 on a loop`.
- Across repeated clip loops, the sampled memory counter refilled and reset (including 5.8 s followed by 1.6 s). The rendered test bars remained visible. No full-frame red/blue burst was observed in the sampled wrap checks; there were localized spectral fringes on the test pattern. This is not a claim about a real recording's depth quality.
- The console contained the documented MediaPipe `Created TensorFlow Lite XNNPACK delegate` INFO message reported as an error, and MediaPipe warnings about OpenGL error checking/feedback tensors. No application, loader, shader or link error appeared.

`recorded-video.png` is the actual captured browser window after model loading. `test-room.png` is a fresh `?source=scene` regression view, reporting exact test-room depth and rendering normally.

## Automated checks

Typecheck, 18 tests and production build pass. The four new source tests cover monotonic/repeated media time, backward seeks/loops invalidating an inference epoch, forward gaps and rejection of non-local clip URLs.

## Not verified

The physical webcam path was not re-tested. It still creates and plays the same muted, inline stream video before entering the shared processing function. No camera permission, camera calibration, lighting performance or real-video physical accuracy is claimed here.
