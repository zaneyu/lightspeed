// Finds a face in the camera picture, so the depth model's relative depth can
// be given a real scale: two eyes about 63 mm apart, seen N pixels apart, are
// a known distance away (physics.ts faceDistance). Uses MediaPipe's BlazeFace
// (short range, ~230 kB, CPU), served locally like everything else.
import { FaceDetector, FilesetResolver } from '@mediapipe/tasks-vision';

export interface FaceSighting {
  /** Eye gap in pixels of the source frame. */
  eyeGapPx: number;
  /** Box between the eyes and the mouth, normalised [0, 1], top-left origin, unmirrored. */
  box: { x0: number; y0: number; x1: number; y1: number };
}

export class FaceFinder {
  private constructor(private detector: FaceDetector) {}

  static async create(base: string): Promise<FaceFinder> {
    const fileset = await FilesetResolver.forVisionTasks(new URL('mediapipe', base).href);
    const detector = await FaceDetector.createFromOptions(fileset, {
      baseOptions: { modelAssetPath: new URL('models/blaze_face_short_range.tflite', base).href, delegate: 'CPU' },
      runningMode: 'VIDEO',
      minDetectionConfidence: 0.6,
    });
    return new FaceFinder(detector);
  }

  /** The largest face in `video`, or null. `timestampMs` must increase between calls. */
  find(video: HTMLVideoElement, timestampMs: number): FaceSighting | null {
    const result = this.detector.detectForVideo(video, timestampMs);
    let best: FaceSighting | null = null;
    let bestArea = 0;
    for (const d of result.detections) {
      // BlazeFace keypoints: 0 right eye, 1 left eye, 2 nose tip, 3 mouth, 4 and 5 ears.
      const [eyeA, eyeB, , mouth] = d.keypoints;
      const area = (d.boundingBox?.width ?? 0) * (d.boundingBox?.height ?? 0);
      if (!eyeA || !eyeB || !mouth || area <= bestArea) continue;
      bestArea = area;
      const w = video.videoWidth;
      const h = video.videoHeight;
      best = {
        eyeGapPx: Math.hypot((eyeA.x - eyeB.x) * w, (eyeA.y - eyeB.y) * h),
        box: {
          x0: Math.min(eyeA.x, eyeB.x),
          x1: Math.max(eyeA.x, eyeB.x),
          y0: Math.min(eyeA.y, eyeB.y),
          y1: mouth.y,
        },
      };
    }
    return best;
  }
}
