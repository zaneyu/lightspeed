export interface ClapState {
  history: readonly (readonly [number, number])[];
  lastAt: number;
  analysedAt: number;
  quietAt: number;
  lastTriggerAt: number;
}

export function initialClapState(): ClapState {
  return { history: [], lastAt: -Infinity, analysedAt: -Infinity, quietAt: -Infinity, lastTriggerAt: -Infinity };
}

/** Pure onset detector: five-second background median, 30ms rise, 1.5s refractory. */
export function detectClap(state: ClapState, samples: Float32Array, at: number, sampleRate = 48000): { state: ClapState; triggered: boolean } {
  if (samples.length < 4 || samples.length % 4 || !Number.isFinite(at) || at <= state.lastAt
    || !Number.isFinite(sampleRate) || sampleRate <= 0) return { state, triggered: false };
  const width = samples.length / 4;
  const power = [0, 0, 0, 0];
  for (let i = 0; i < samples.length; i++) power[Math.floor(i / width)] += samples[i] * samples[i];
  const rms = Math.sqrt(power.reduce((sum, value) => sum + value, 0) / samples.length);
  if (!Number.isFinite(rms)) return { state, triggered: false };
  const history = state.history.filter(([time]) => time >= at - 5000);
  const sorted = history.map(([, value]) => value).sort((a, b) => a - b);
  const levels = power.map(value => Math.sqrt(value / width));
  const background = sorted.length ? sorted[Math.floor(sorted.length / 2)] : levels[0];
  const onsetFloor = Math.max(0.01, 2 * background);
  let quietAt = state.quietAt, analysedAt = state.analysedAt, onset = false;
  const windowMs = 1000 * width / sampleRate;
  for (let i = 0; i < 4; i++) {
    const time = at - (3.5 - i) * windowMs;
    if (time <= analysedAt) continue; // overlapping buffers must not move time backwards
    if (levels[i] <= onsetFloor) quietAt = time;
    else if (levels[i] > 0.04 && levels[i] > 6 * background && time - quietAt <= 30) onset = true;
    analysedAt = time;
  }
  const triggered = onset && at - state.lastTriggerAt >= 1500;
  return { triggered, state: { history: [...history, [at, rms]], lastAt: at, analysedAt, quietAt,
    lastTriggerAt: triggered ? at : state.lastTriggerAt } };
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
      analyser.fftSize = 2048;
      analyser.smoothingTimeConstant = 0;
      source.connect(analyser); // No destination: nothing is played back or recorded.
      const samples = new Float32Array(analyser.fftSize);
      const tick: FrameRequestCallback = at => {
        if (generation !== this.generation) return;
        analyser.getFloatTimeDomainData(samples);
        const next = detectClap(this.detector, samples, at, context.sampleRate);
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
