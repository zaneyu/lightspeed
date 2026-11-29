// The guided demo: a ~55 second script that drives the controls by itself and
// tells the viewer what to do, so a judge gets the whole story even when the
// presenter is busy. It also runs on a loop as the attract mode when nobody has
// touched the laptop for a while.
import { sliderToSpeed, speedToSlider } from './physics';

export type Source = 'camera' | 'scene';

export interface TourHost {
  source: Source;
  getSpeed(): number;
  setSpeed(speed: number): void;
  flashSeconds(): number;
  setView(view: { split?: boolean; mode?: 0 | 1 | 2; doppler?: boolean; ghost?: boolean; boost?: number; boostMs?: number }): void;
  flash(): void;
}

interface Step {
  title: string;
  body: string;
  /** Replacements for the test room, where there is nobody to wave. */
  scene?: { title: string; body: string; speed?: number };
  ms: number;
  speed?: number; // set at the start of the step
  sweepTo?: number; // animate the dial from its current position to this speed
  split?: boolean;
  mode?: 0 | 1 | 2;
  ghost?: boolean;
  boost?: number;
  boostMs?: number;
  flashes?: number[]; // ms into the step
}

const WALKING = 1.4;

const STEPS: Step[] = [
  { title: 'This is real light.', body: 'Everything you see here is about 10 nanoseconds old.', ms: 4500, speed: Infinity, split: false, mode: 0, boost: 0 },
  { title: 'Now light crawls at walking pace.', body: '1.4 metres a second. The far side of the room is now seconds in the past.', ms: 6000, sweepTo: WALKING },
  {
    title: 'Wave at the camera.',
    body: 'Your hand reaches the screen before your body does. The white outline is where you really are.',
    scene: { title: 'Watch the two clocks.', body: 'The far clock runs behind the near one: its light set off earlier.' },
    ms: 7500,
    ghost: true,
  },
  {
    title: 'Lean in fast, then back.',
    body: 'Coming towards us you turn blue, going away red. Gentle moves are too slow to show.',
    scene: { title: 'The white ball swings towards us and away.', body: 'Coming closer it turns blue and brighter. Going away it turns red and dimmer.' },
    ms: 8000,
  },
  {
    title: 'A camera flash, at walking pace.',
    body: 'The light sweeps out across the room, then comes back to us.',
    // The test room is 3.5-8 m deep: at walking pace its flash would take 11 s, so jog.
    scene: { title: 'A camera flash, at jogging pace.', body: 'The light sweeps out across the room, then comes back to us.', speed: 3 },
    ms: 7000,
    flashes: [300],
  },
  { title: 'Left: real light. Right: slow light.', body: 'The same flash, seen at two speeds of light.', ms: 7000, split: true, flashes: [800] },
  { title: 'Now walk into the room at 0.8 m/s.', body: 'At this speed of light, a stroll is relativistic: the room crowds ahead and turns blue.',
    scene: { title: 'Fly through the room at 0.8 m/s.', body: 'At this speed of light, a stroll is relativistic: the room crowds ahead and turns blue.' },
    ms: 7000, speed: WALKING, boost: 0.8, boostMs: 2000 },
  { title: 'How old is each pixel?', body: 'Blue is light from now. Red set off seconds ago.', ms: 6500, split: false, mode: 1, boost: 0 },
];

const SWEEP_MS = 3000;

export class Tour {
  private index = -1;
  private stepStart = 0;
  private stepMs = 0;
  private fired = 0;
  private flashUntil = -Infinity;
  private sweepFrom = 1;
  private loop = false;
  private raf = 0;
  private readonly titleEl: HTMLElement;
  private readonly bodyEl: HTMLElement;
  private readonly barEl: HTMLElement;
  private readonly hintEl: HTMLElement;

  constructor(private host: TourHost, private el: HTMLElement, private onChange: (running: boolean) => void) {
    this.titleEl = el.querySelector('.tour-title')!;
    this.bodyEl = el.querySelector('.tour-body')!;
    this.barEl = el.querySelector('.tour-bar')!;
    this.hintEl = el.querySelector('.tour-hint')!;
  }

  get running(): boolean {
    return this.index >= 0;
  }

  /** `loop` = attract mode: repeat forever and invite people to take over. */
  start(loop: boolean): void {
    this.stop(false);
    this.flashUntil = -Infinity;
    this.loop = loop;
    this.hintEl.textContent = loop ? 'Press any key to take over' : 'Esc to stop';
    this.el.hidden = false;
    this.enter(0);
    this.onChange(true);
    this.raf = requestAnimationFrame(this.tick);
  }

  /** Stop and put the view back to the interactive default (walking pace, plain picture). */
  stop(reset = true): void {
    if (!this.running) return;
    cancelAnimationFrame(this.raf);
    this.index = -1;
    this.el.hidden = true;
    if (reset) {
      this.host.setView({ split: false, mode: 0, doppler: true, ghost: false, boost: 0 });
      this.host.setSpeed(WALKING);
    }
    this.onChange(false);
  }

  private enter(i: number): void {
    const step = STEPS[i];
    this.index = i;
    this.stepStart = performance.now();
    this.fired = 0;
    const text = this.host.source === 'scene' && step.scene ? step.scene : step;
    this.titleEl.textContent = text.title;
    this.bodyEl.textContent = text.body;
    const speed = this.host.source === 'scene' && step.scene?.speed !== undefined ? step.scene.speed : step.speed;
    if (speed !== undefined) this.host.setSpeed(speed);
    this.stepMs = step.flashes?.length
      ? Math.min(11_000, Math.max(7_000, this.host.flashSeconds() * 1000 + 1_500))
      : step.ms;
    if (step.sweepTo !== undefined) this.sweepFrom = speedToSlider(this.host.getSpeed());
    this.host.setView({ split: step.split, mode: step.mode, doppler: true, boost: step.boost, boostMs: step.boostMs,
      ghost: this.host.source === 'camera' && step.ghost === true });
  }

  private tick = (now: number): void => {
    if (!this.running) return;
    const step = STEPS[this.index];
    const t = now - this.stepStart;
    if (step.sweepTo !== undefined) {
      const u = Math.min(1, t / SWEEP_MS);
      const ease = u * u * (3 - 2 * u);
      const to = speedToSlider(step.sweepTo);
      this.host.setSpeed(u >= 1 ? step.sweepTo : sliderToSpeed(Math.min(0.998, this.sweepFrom + (to - this.sweepFrom) * ease)));
    }
    while (step.flashes && this.fired < step.flashes.length && t >= step.flashes[this.fired] && now >= this.flashUntil) {
      this.host.flash();
      this.fired++;
      const seconds = this.host.flashSeconds();
      this.flashUntil = now + (Number.isFinite(seconds) ? Math.max(0, seconds) * 1000 : 0);
    }
    this.barEl.style.transform = `scaleX(${Math.min(1, t / this.stepMs)})`;
    if (t >= this.stepMs) {
      if (this.index + 1 < STEPS.length) this.enter(this.index + 1);
      else if (this.loop) this.enter(0);
      else return this.stop();
    }
    this.raf = requestAnimationFrame(this.tick);
  };
}
