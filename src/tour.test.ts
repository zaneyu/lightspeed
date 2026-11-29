import { afterEach, expect, it, vi } from 'vitest';
import { Tour, type Source } from './tour';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function setup(source: Source) {
  let now = 0, speed = 1.4;
  let callback: FrameRequestCallback = () => {};
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => { callback = next; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const nodes = Object.fromEntries(['.tour-title', '.tour-body', '.tour-bar', '.tour-hint']
    .map(key => [key, { textContent: '', style: { transform: '' } }]));
  const element = { hidden: true, querySelector: (key: string) => nodes[key] } as unknown as HTMLElement;
  const host = { source, getSpeed: () => speed, setSpeed: (value: number) => { speed = value; },
    flashSeconds: () => 12 / speed, setView: vi.fn(), flash: vi.fn() };
  const tour = new Tour(host, element, vi.fn());
  return { tour, host, nodes, tick: (time: number) => { now = time; callback(time); } };
}

it('shows the present outline in the camera wave step, then clears it on the next step and stop', () => {
  const { tour, host, nodes, tick } = setup('camera');
  tour.start(false);
  expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ ghost: false }));
  tick(4500); tick(10_500);
  expect(nodes['.tour-title'].textContent).toBe('Wave at the camera.');
  expect(nodes['.tour-body'].textContent).toContain('white outline');
  expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ ghost: true }));
  tick(18_000);
  expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ ghost: false }));
  tour.stop();
  expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ ghost: false }));
});

it('keeps the outline off for the test-room wording of the wave step', () => {
  const { tour, host, nodes, tick } = setup('scene');
  tour.start(false); tick(4500); tick(10_500);
  expect(nodes['.tour-title'].textContent).toBe('Watch the two clocks.');
  expect(nodes['.tour-body'].textContent).not.toContain('white outline');
  expect(host.setView.mock.calls.every(([view]) => view.ghost === false)).toBe(true);
  tour.stop();
});

it('waits for each flash return and gives the camera flash step 10.1 seconds', () => {
  const { tour, host, nodes, tick } = setup('camera');
  tour.start(false);
  tick(4500); tick(10_500); tick(18_000); tick(26_000);
  expect(nodes['.tour-title'].textContent).toBe('A camera flash, at walking pace.');

  tick(26_299);
  expect(host.flash).not.toHaveBeenCalled();
  tick(26_300);
  expect(host.flash).toHaveBeenCalledTimes(1);

  // 2 × 6 m / 1.4 m/s + 1.5 s = 10.071 s, rounded by frame time to 10.1 s.
  tick(36_071);
  expect(nodes['.tour-title'].textContent).toBe('A camera flash, at walking pace.');
  tick(36_072);
  expect(nodes['.tour-title'].textContent).toBe('Left: real light. Right: slow light.');
  tick(36_871);
  expect(host.flash).toHaveBeenCalledTimes(1);
  tick(36_872);
  expect(host.flash).toHaveBeenCalledTimes(2);
  tour.stop();
});

it('starts a restarted tour without the previous run’s flash cooldown', () => {
  const { tour, host, tick } = setup('scene');
  tour.start(false);
  tick(4500); tick(10_500); tick(18_000); tick(26_000); tick(26_300);
  expect(host.flash).toHaveBeenCalledTimes(1);

  tour.start(false);
  tick(30_800); tick(36_800); tick(44_300); tick(52_300); tick(52_600);
  expect(host.flash).toHaveBeenCalledTimes(2);
  tour.stop();
});
