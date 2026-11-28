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
    setView: vi.fn(), flash: vi.fn() };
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
