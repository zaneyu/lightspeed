import { expect, it, vi } from 'vitest';
import { ClapInput, clapCaption, detectClap, initialClapState, type ClapAudio } from './clap';

function wave(amplitude: number | ((i: number) => number)): Float32Array {
  return Float32Array.from({ length: 2048 }, (_, i) => (typeof amplitude === 'number' ? amplitude : amplitude(i)) * Math.sin(i * Math.PI / 8));
}

function burst(window = 3): Float32Array {
  return wave(i => Math.floor(i / 512) === window ? 0.8 : 0.005);
}

it('detects a sharp waveform onset and enforces the full 1.5 second refractory period', () => {
  let state = initialClapState();
  const events: number[] = [];
  for (let at = 0; at <= 2048; at += 16) {
    const next = detectClap(state, [512, 2000, 2048].includes(at) ? burst() : wave(0.005), at);
    state = next.state;
    if (next.triggered) events.push(at);
  }
  expect(events).toEqual([512, 2048]);
});

it('does not trigger on steady hall noise or a rise that takes longer than 30ms', () => {
  for (const slowRise of [false, true]) {
    let state = initialClapState();
    for (let at = 0; at <= 6000; at += 16) {
      const amplitude = slowRise ? (i: number) => 0.005 + Math.min(0.6, Math.max(0, at - (2048 - i) / 48 - 500) * 0.0012) : 0.12 + 0.01 * Math.sin(at / 100);
      const next = detectClap(state, wave(amplitude), at);
      expect(next.triggered).toBe(false);
      state = next.state;
    }
    expect(state.history[0][0]).toBeGreaterThanOrEqual(state.lastAt - 5000);
  }
});

it.each([40, 50])('detects peaks anywhere in the buffer after a %ims frame gap', gap => {
  for (let window = 0; window < 4; window++) {
    let state = initialClapState();
    const ticks = gap === 40 ? [0, 40, 80, 120] : [0, 16, 32, 48];
    for (const at of ticks) state = detectClap(state, wave(0.005), at).state;
    expect(detectClap(state, burst(window), ticks[3] + gap).triggered).toBe(true);
  }
});

it('ignores invalid samples and does not mistake a uniformly loud buffer for an onset', () => {
  const state = detectClap(initialClapState(), wave(0.005), 100).state;
  for (const [samples, at] of [[wave(1), 100], [wave(1), NaN], [new Float32Array(), 116], [wave(NaN), 116]] as const) {
    expect(detectClap(state, samples, at)).toEqual({ state, triggered: false });
  }
  expect(detectClap(state, wave(0.8), 200).triggered).toBe(false);
});

it('uses face distance or the fallback and omits the caption at real light', () => {
  const text = clapCaption(0.5, 1.4);
  expect(text).toContain('0.4 s'); expect(text).toContain('245 times as fast');
  expect(clapCaption(NaN, 1.4)).toBe(text);
  expect(clapCaption(1.4, 1.4)).toContain('1.0 s');
  expect(clapCaption(0.5, 500)).toContain('0.69 times as fast');
  for (const c of [Infinity, NaN, 0, -1]) expect(clapCaption(0.5, c)).toBeNull();
});

function device() {
  const stop = vi.fn();
  const track = { stop, addEventListener: vi.fn() };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  const source = { connect: vi.fn(), disconnect: vi.fn() };
  const context = { sampleRate: 48000, resume: vi.fn().mockResolvedValue(undefined), close: vi.fn().mockResolvedValue(undefined),
    createMediaStreamSource: vi.fn(() => source), createAnalyser: () => ({ fftSize: 512, smoothingTimeConstant: 0, getFloatTimeDomainData: vi.fn() }) };
  const audio = { getStream: vi.fn().mockResolvedValue(stream), context: vi.fn(() => context),
    requestFrame: vi.fn(() => 7), cancelFrame: vi.fn() };
  return { stream, stop, track, source, context, audio, input: (denied = vi.fn()) => new ClapInput(vi.fn(), denied, audio as unknown as ClapAudio) };
}

it('does no audio work while off and releases tracks, nodes, context and frame on disable', async () => {
  // Also safe with browser globals absent: the default-off path never reads them.
  await new ClapInput(vi.fn(), vi.fn()).setEnabled(false);
  const d = device(), input = d.input();
  await input.setEnabled(false);
  expect(d.audio.getStream).not.toHaveBeenCalled(); expect(d.audio.context).not.toHaveBeenCalled();
  await input.setEnabled(true);
  expect(d.source.connect).toHaveBeenCalled(); expect(d.audio.requestFrame).toHaveBeenCalledOnce();
  await input.setEnabled(false);
  expect(d.stop).toHaveBeenCalledOnce(); expect(d.source.disconnect).toHaveBeenCalledOnce();
  expect(d.context.close).toHaveBeenCalledOnce(); expect(d.audio.cancelFrame).toHaveBeenCalledWith(7);
});

it('stops a late permission grant after the user switches off and does not start analysis', async () => {
  const d = device(), denied = vi.fn();
  let grant!: (stream: MediaStream) => void;
  d.audio.getStream.mockImplementation(() => new Promise(resolve => { grant = resolve; }));
  const input = d.input(denied), pending = input.setEnabled(true);
  await input.setEnabled(false); grant(d.stream); await pending;
  expect(d.stop).toHaveBeenCalledOnce(); expect(d.audio.requestFrame).not.toHaveBeenCalled();
  expect(denied).not.toHaveBeenCalled();
});

it('reports denied permission and closes the unused context', async () => {
  const d = device(), denied = vi.fn();
  d.audio.getStream.mockRejectedValue(new Error('NotAllowedError'));
  await d.input(denied).setEnabled(true);
  expect(denied).toHaveBeenCalledOnce(); expect(d.context.close).toHaveBeenCalledOnce();
  expect(d.audio.requestFrame).not.toHaveBeenCalled();
});

it('releases analysis if permission is revoked or the microphone track ends', async () => {
  const d = device(), denied = vi.fn(), input = d.input(denied);
  await input.setEnabled(true);
  d.track.addEventListener.mock.calls[0][1]();
  expect(denied).toHaveBeenCalledOnce(); expect(d.stop).toHaveBeenCalledOnce();
  expect(d.context.close).toHaveBeenCalledOnce(); expect(d.audio.cancelFrame).toHaveBeenCalledWith(7);
});
