import type { WorkerIn, WorkerOut } from './depth.worker';

type DepthPort = Pick<Worker, 'postMessage' | 'terminate'> & {
  onmessage: ((event: MessageEvent<WorkerOut>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
};

/** A failed worker is replaced after 2 s, at most three times per session. */
export class DepthRecovery {
  ready = false;
  generation = 0;
  private worker: DepthPort | null = null;
  private retries = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private disposed = false;

  constructor(
    private create: () => DepthPort,
    private init: Extract<WorkerIn, { type: 'init' }>,
    private message: (message: WorkerOut) => void,
    private failed: (reason: string, retrying: boolean) => void,
  ) { this.start(); }

  private start(): void {
    if (this.disposed) return;
    const generation = ++this.generation;
    try {
      const worker = this.worker = this.create();
      worker.onmessage = event => {
        if (generation !== this.generation || this.disposed) return;
        if (event.data.type === 'error') this.fail(event.data.message);
        else {
          if (event.data.type === 'ready') this.ready = true;
          this.message(event.data);
        }
      };
      worker.onerror = event => {
        event.preventDefault();
        if (generation === this.generation && !this.disposed) this.fail(event.message || 'the depth worker crashed');
      };
      worker.postMessage(this.init);
    } catch (error) { this.fail(String(error)); }
  }

  private fail(reason: string): void {
    this.generation++;
    this.ready = false;
    this.worker?.terminate();
    this.worker = null;
    const retrying = this.retries < 3;
    this.failed(reason, retrying);
    if (retrying) {
      this.retries++;
      this.timer = setTimeout(() => this.start(), 2000);
    }
  }

  /** Owns the bitmap, including closing it if its capture predates a restart. */
  frame(bitmap: ImageBitmap, generation: number): boolean {
    if (!this.ready || !this.worker || generation !== this.generation) { bitmap.close(); return false; }
    try { this.worker.postMessage({ type: 'frame', bitmap } satisfies WorkerIn, [bitmap]); return true; }
    catch (error) { bitmap.close(); this.fail(String(error)); return false; }
  }

  dispose(): void {
    this.disposed = true;
    this.ready = false;
    this.generation++;
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
  }
}

/** Retain the source/worker while only the lost graphics resource is rebuilt. */
export class ContextRecovery<T> {
  current: T | null;
  constructor(events: EventTarget, create: () => T, changed: (resource: T | null) => void,
    status: (message: string) => void) {
    this.current = create();
    changed(this.current);
    events.addEventListener('webglcontextlost', event => {
      event.preventDefault();
      this.current = null;
      changed(null);
      status('Graphics lost, waiting to restore…');
    });
    events.addEventListener('webglcontextrestored', () => {
      try {
        this.current = create();
        changed(this.current);
        status('');
      } catch (error) { status(`Graphics could not restart: ${String(error)}. Reload to try again.`); }
    });
  }
}

/** Retry a disconnected camera every 2 s without overlapping permission calls. */
export function reconnect<T>(connect: () => Promise<T>, connected: (value: T) => void): void {
  const attempt = async () => {
    try { connected(await connect()); }
    catch { setTimeout(() => void attempt(), 2000); }
  };
  setTimeout(() => void attempt(), 2000);
}
