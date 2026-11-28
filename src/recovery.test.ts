import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContextRecovery, DepthRecovery, reconnect } from './recovery';
import { VideoClock } from './video-source';
import type { WorkerOut } from './depth.worker';

class FakeWorker {
  onmessage: ((event: MessageEvent<WorkerOut>) => void) | null = null;
  onerror: ((event: ErrorEvent) => void) | null = null;
  postMessage = vi.fn();
  terminate = vi.fn();
  emit(message: WorkerOut): void { this.onmessage?.({ data: message } as MessageEvent<WorkerOut>); }
}

afterEach(() => { vi.useRealTimers(); });

function setup() {
  vi.useFakeTimers();
  const workers: FakeWorker[] = [];
  const failed = vi.fn();
  const message = vi.fn();
  const recovery = new DepthRecovery(() => {
    const worker = new FakeWorker(); workers.push(worker); return worker;
  }, { type: 'init', base: 'http://localhost/', width: 392, height: 224 }, message, failed);
  return { recovery, workers, failed, message };
}

describe('depth worker recovery', () => {
  it('keeps the last depth while restarting after 2 s, and ignores retired-worker messages', () => {
    const { recovery, workers, failed, message } = setup();
    const map = { type: 'depth', data: new Float32Array([2, 3]), width: 2, height: 1, ms: 10 } as const;
    workers[0].emit({ type: 'ready', device: 'webgpu' });
    workers[0].emit(map);
    workers[0].emit({ type: 'error', message: 'GPU hiccup' });
    expect(recovery.ready).toBe(false);
    expect(workers[0].terminate).toHaveBeenCalledOnce();
    expect(failed).toHaveBeenLastCalledWith('GPU hiccup', true);
    expect(message).toHaveBeenLastCalledWith(map); // no flat/empty replacement is delivered
    workers[0].emit({ type: 'ready', device: 'wasm' });
    expect(recovery.ready).toBe(false);
    vi.advanceTimersByTime(1999);
    expect(workers).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(workers).toHaveLength(2);
    expect(workers[1].postMessage).toHaveBeenCalledWith({ type: 'init', base: 'http://localhost/', width: 392, height: 224 });
    workers[1].emit({ type: 'ready', device: 'webgpu' });
    expect(recovery.ready).toBe(true);
    recovery.dispose();
  });

  it('handles onerror and stops after three replacements, including failures after ready', () => {
    const { recovery, workers, failed } = setup();
    const preventDefault = vi.fn();
    for (let i = 0; i < 4; i++) {
      workers[i].emit({ type: 'ready', device: 'webgpu' });
      workers[i].onerror?.({ message: 'worker crashed', preventDefault } as unknown as ErrorEvent);
      vi.advanceTimersByTime(2000);
    }
    expect(preventDefault).toHaveBeenCalledTimes(4);
    expect(workers).toHaveLength(4);
    expect(failed).toHaveBeenLastCalledWith('worker crashed', false);
    expect(recovery.ready).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(workers).toHaveLength(4);
    recovery.dispose();
  });

  it('closes stale captures and transfers only frames captured for the current ready worker', () => {
    const { recovery, workers } = setup();
    workers[0].emit({ type: 'ready', device: 'webgpu' });
    const oldGeneration = recovery.generation;
    workers[0].emit({ type: 'error', message: 'lost' });
    vi.advanceTimersByTime(2000);
    workers[1].emit({ type: 'ready', device: 'webgpu' });
    const bitmap = { close: vi.fn() } as unknown as ImageBitmap;
    expect(recovery.frame(bitmap, oldGeneration)).toBe(false);
    expect(bitmap.close).toHaveBeenCalledOnce();
    const fresh = { close: vi.fn() } as unknown as ImageBitmap;
    expect(recovery.frame(fresh, recovery.generation)).toBe(true);
    expect(workers[1].postMessage).toHaveBeenLastCalledWith({ type: 'frame', bitmap: fresh }, [fresh]);
    expect(fresh.close).not.toHaveBeenCalled();
    recovery.dispose();
  });

  it('cancels a pending restart on disposal and recovers from a factory failure', () => {
    vi.useFakeTimers();
    const failed = vi.fn();
    const create = vi.fn(() => { throw new Error('worker unavailable'); });
    const recovery = new DepthRecovery(create,
      { type: 'init', base: '/', width: 392, height: 224 }, vi.fn(), failed);
    expect(failed).toHaveBeenCalledWith('Error: worker unavailable', true);
    recovery.dispose();
    vi.advanceTimersByTime(2000);
    expect(create).toHaveBeenCalledOnce();
  });

  it('provides a useful status reason for module-worker errors with an empty message', () => {
    const { recovery, workers, failed } = setup();
    workers[0].onerror?.({ message: '', preventDefault: vi.fn() } as unknown as ErrorEvent);
    expect(failed).toHaveBeenCalledWith('the depth worker crashed', true);
    recovery.dispose();
  });
});

it('prevents default context loss, suspends uploads, and recreates graphics on restoration', () => {
  const canvas = new EventTarget();
  const create = vi.fn(() => ({}));
  const changed = vi.fn(), status = vi.fn();
  const graphics = new ContextRecovery(canvas, create, changed, status);
  const original = graphics.current;
  const loss = new Event('webglcontextlost', { cancelable: true });
  canvas.dispatchEvent(loss);
  expect(loss.defaultPrevented).toBe(true);
  expect(graphics.current).toBeNull();
  expect(changed).toHaveBeenLastCalledWith(null);
  canvas.dispatchEvent(new Event('webglcontextrestored'));
  expect(create).toHaveBeenCalledTimes(2);
  expect(graphics.current).not.toBe(original);
  expect(changed).toHaveBeenLastCalledWith(graphics.current);
  expect(status).toHaveBeenLastCalledWith('');
});

it('retries a disconnected camera at 2 s intervals without overlapping getUserMedia', async () => {
  vi.useFakeTimers();
  let resolve!: (value: string) => void;
  const connect = vi.fn<() => Promise<string>>()
    .mockRejectedValueOnce(new Error('camera in use'))
    .mockImplementationOnce(() => new Promise(done => { resolve = done; }));
  const connected = vi.fn();
  reconnect(connect, connected);
  await vi.advanceTimersByTimeAsync(1999);
  expect(connect).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await vi.advanceTimersByTimeAsync(2000);
  expect(connect).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(connect).toHaveBeenCalledTimes(2);
  resolve('new stream');
  await vi.advanceTimersByTimeAsync(0);
  expect(connected).toHaveBeenCalledWith('new stream');
  await vi.advanceTimersByTimeAsync(10_000);
  expect(connect).toHaveBeenCalledTimes(2);
  const clock = new VideoClock();
  clock.observe(1);
  clock.reset();
  expect(clock.epoch).toBe(1);
  expect(clock.observe(2)).toEqual({ wrapped: false, dt: null });
});
