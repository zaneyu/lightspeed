export interface ClapState {
  history: readonly (readonly [number, number])[];
  lastAt: number;
  lastRms: number;
  risingAt: number | null;
  lastTriggerAt: number;
}

export function initialClapState(): ClapState {
  return { history: [], lastAt: -Infinity, lastRms: 0, risingAt: null, lastTriggerAt: -Infinity };
}

/** Pure onset detector: five-second background median, 30ms rise, 1.5s refractory. */
export function detectClap(state: ClapState, samples: Float32Array, at: number): { state: ClapState; triggered: boolean } {
  if (!samples.length || !Number.isFinite(at) || at <= state.lastAt) return { state, triggered: false };
  let power = 0;
  for (const value of samples) power += value * value;
  const rms = Math.sqrt(power / samples.length);
  if (!Number.isFinite(rms)) return { state, triggered: false };
  const history = state.history.filter(([time]) => time >= at - 5000);
  const sorted = history.map(([, value]) => value).sort((a, b) => a - b);
  const background = sorted.length ? sorted[Math.floor(sorted.length / 2)] : rms;
  const onsetFloor = Math.max(0.01, 2 * background);
  let risingAt = state.risingAt;
  const gap = at - state.lastAt;
  if (rms <= onsetFloor || gap > 30) risingAt = null;
  else if (risingAt === null && state.lastRms <= onsetFloor) {
    const fraction = (onsetFloor - state.lastRms) / (rms - state.lastRms);
    risingAt = state.lastAt + gap * Math.min(1, Math.max(0, fraction));
  }
  const triggered = risingAt !== null && at - risingAt <= 30 && rms > 0.04 && rms > 6 * background
    && at - state.lastTriggerAt >= 1500;
  return { triggered, state: { history: [...history, [at, rms]], lastAt: at, lastRms: rms,
    risingAt: triggered ? null : risingAt, lastTriggerAt: triggered ? at : state.lastTriggerAt } };
}

export function clapCaption(metres: number, speed: number): string | null {
  if (!Number.isFinite(speed) || speed <= 0) return null;
  const distance = Number.isFinite(metres) && metres >= 0.2 && metres <= 4 ? metres : 0.5;
  const ratio = 343 / speed;
  const factor = ratio >= 10 ? ratio.toFixed(0) : ratio >= 1 ? ratio.toFixed(1) : ratio.toFixed(2);
  return `You heard that clap at once. Its light takes ${(distance / speed).toFixed(1)} s to reach the camera. Sound is now ${factor} times as fast as light.`;
}

export interface ClapAudio {
  getStream(): Promise<MediaStream>;
  context(): AudioContext;
  requestFrame(callback: FrameRequestCallback): number;
  cancelFrame(id: number): void;
}

const browserAudio: ClapAudio = {
  getStream: () => navigator.mediaDevices.getUserMedia({ audio: {
    echoCancellation: false, noiseSuppression: false, autoGainControl: false,
  } }),
  context: () => new AudioContext(),
  requestFrame: callback => requestAnimationFrame(callback),
  cancelFrame: id => cancelAnimationFrame(id),
};

/** No browser/audio work happens until setEnabled(true), called by a user toggle. */
export class ClapInput {
  private generation = 0;
  private stream: MediaStream | null = null;
  private context: AudioContext | null = null;
  private source: MediaStreamAudioSourceNode | null = null;
  private frame: number | null = null;
  private detector = initialClapState();

  constructor(private readonly trigger: () => void, private readonly denied: () => void,
    private readonly audio: ClapAudio = browserAudio) {}

  async setEnabled(on: boolean): Promise<void> {
    const generation = ++this.generation;
    this.release();
    if (!on) return;
    try {
      // Resume while still in the user's click/key gesture. Rejections are handled
      // immediately even if the permission prompt takes a long time to finish.
      const context = this.context = this.audio.context();
      const resumed = context.resume().then(() => true, () => false);
      const stream = await this.audio.getStream();
      if (generation !== this.generation) { stream.getTracks().forEach(track => track.stop()); return; }
      this.stream = stream;
      if (!await resumed) throw new Error('Audio unavailable');
      if (generation !== this.generation) return;
      for (const track of stream.getTracks()) track.addEventListener('ended', () => {
        if (generation === this.generation) { this.generation++; this.release(); this.denied(); }
      }, { once: true });
      const source = this.source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser); // No destination: nothing is played back or recorded.
      const samples = new Float32Array(analyser.fftSize);
      const tick: FrameRequestCallback = at => {
        if (generation !== this.generation) return;
        analyser.getFloatTimeDomainData(samples);
        const next = detectClap(this.detector, samples, at);
        this.detector = next.state;
        if (next.triggered) this.trigger();
        if (generation === this.generation) this.frame = this.audio.requestFrame(tick);
      };
      this.frame = this.audio.requestFrame(tick);
    } catch {
      if (generation === this.generation) { this.release(); this.denied(); }
    }
  }

  private release(): void {
    if (this.frame !== null) this.audio.cancelFrame(this.frame);
    this.frame = null;
    this.source?.disconnect();
    this.source = null;
    this.stream?.getTracks().forEach(track => track.stop());
    this.stream = null;
    if (this.context) void this.context.close().catch(() => {});
    this.context = null;
    this.detector = initialClapState();
  }
}
