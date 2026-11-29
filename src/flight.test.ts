import { afterEach, expect, it, vi } from 'vitest';
import { Flight } from './flight';
import { Tour, type Source } from './tour';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('starts forward, accelerates at 0.5 m/s² and caps both axes as light speed changes', () => {
  const flight = new Flight();
  expect(flight.active).toBe(false);
  flight.toggle(true, 0);
  expect(flight.velocity).toEqual([0, 0, 0.7]);
  for (let now = 100; now <= 1000; now += 100) flight.update(now, Infinity, new Set(['i', 'j']));
  expect(flight.velocity[2]).toBeCloseTo(1.2);
  expect(flight.velocity[0]).toBeCloseTo(-0.5);
  flight.update(1100, 1.4, new Set());
  expect(flight.velocity[2]).toBeCloseTo(0.6 * 1.4);
  expect(flight.velocity[0]).toBeCloseTo(-0.35 * 1.4);
  for (let now = 1200; now <= 10_000; now += 100) flight.update(now, 1.4, new Set(['k', 'l']));
  expect(flight.velocity[2]).toBeCloseTo(-0.6 * 1.4);
  expect(flight.velocity[0]).toBeCloseTo(0.35 * 1.4);
});

it('eases Fly off over exactly one second and reaches an exact zero-boost state', () => {
  const flight = new Flight(); flight.toggle(true, 0); flight.toggle(false, 1000);
  flight.update(1500, 1.4, new Set(['i']));
  expect(flight.velocity[2]).toBeCloseTo(0.35);
  expect(flight.enabled).toBe(false); expect(flight.active).toBe(true);
  flight.update(2000, 1.4, new Set(['i']));
  expect(flight.velocity).toEqual([0, 0, 0]); expect(flight.active).toBe(false);
  flight.command(0.8, 3000, 2000); flight.update(4000, 1.4, new Set());
  expect(flight.velocity[2]).toBeCloseTo(0.4);
  flight.update(5000, 1.4, new Set()); expect(flight.velocity[2]).toBeCloseTo(0.8);
  flight.command(0, 6000); expect(flight.velocity).toEqual([0, 0, 0]);
});

it('lets manual flight input take over a tour sweep without resetting or continuing it', () => {
  const flight = new Flight(); flight.command(0.8, 0, 2000);
  flight.update(1000, 1.4, new Set()); expect(flight.velocity[2]).toBeCloseTo(0.4);
  flight.takeOver(1000); flight.update(1100, 1.4, new Set(['i']));
  expect(flight.enabled).toBe(true); expect(flight.velocity[2]).toBeCloseTo(0.45);
});

it.each(['camera', 'scene'] as Source[])('sweeps flight on in the %s tour and clears it for time map/stop', source => {
  let now = 0, speed = 1.4;
  let callback: FrameRequestCallback = () => {};
  vi.spyOn(performance, 'now').mockImplementation(() => now);
  vi.stubGlobal('requestAnimationFrame', (next: FrameRequestCallback) => { callback = next; return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const nodes = Object.fromEntries(['.tour-title', '.tour-body', '.tour-bar', '.tour-hint'].map(key => [key, { textContent: '', style: {} }]));
  const element = { hidden: true, querySelector: (key: string) => nodes[key] } as unknown as HTMLElement;
  const host = { source, getSpeed: () => speed, setSpeed: (value: number) => { speed = value; },
    flashSeconds: () => 0, setView: vi.fn(), flash: vi.fn() };
  const tour = new Tour(host, element, vi.fn()); tour.start(false);
  for (const time of [4500, 10_500, 18_000, 26_000, 33_000, 40_000]) { now = time; callback(time); }
  expect(speed).toBe(1.4);
  expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ boost: 0.8, boostMs: 2000 }));
  expect(nodes['.tour-title'].textContent).toContain(source === 'scene' ? 'Fly' : 'walk');
  now = 47_000; callback(now);
  expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ boost: 0, mode: 1 }));
  tour.stop(); expect(host.setView).toHaveBeenLastCalledWith(expect.objectContaining({ boost: 0 }));
});
