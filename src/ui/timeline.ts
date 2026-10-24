import { SERIES_MINUTES } from '../nowcast/protocol';

const SPEED = 15; // timeline minutes per second of playback
const HOLD_MS = 1200; // pause at the end of each loop

/** Scrub position in minutes relative to now (−60…+60), shared by the range input and playback. */
export class Timeline {
  minute = 0;
  private raf = 0;
  private playing = false;

  constructor(
    private readonly input: HTMLInputElement,
    private readonly button: HTMLButtonElement,
    private readonly onChange: (minute: number) => void,
    private readonly labels: { play: string; pause: string },
  ) {
    input.min = String(-SERIES_MINUTES);
    input.max = String(SERIES_MINUTES);
    input.addEventListener('input', () => {
      this.stop();
      this.set(Number(input.value));
    });
    button.addEventListener('click', () => (this.playing ? this.stop() : this.play()));
    this.renderButton();
  }

  set(minute: number): void {
    this.minute = Math.max(-SERIES_MINUTES, Math.min(SERIES_MINUTES, minute));
    this.input.value = String(this.minute);
    this.onChange(this.minute);
  }

  /** Loop the whole range; with `once`, sweep −60 → +60 a single time and settle on now. */
  play(once = false): void {
    this.stop();
    this.playing = true;
    this.renderButton();
    let from = once || this.minute >= SERIES_MINUTES - 1 ? -SERIES_MINUTES : this.minute;
    let start = performance.now();
    const tick = (ts: number) => {
      const m = from + ((ts - start) / 1000) * SPEED;
      if (m <= SERIES_MINUTES) {
        this.set(m);
      } else if (ts - start > ((SERIES_MINUTES - from) / SPEED) * 1000 + HOLD_MS) {
        if (once) {
          this.stop();
          this.set(0);
          return;
        }
        from = -SERIES_MINUTES;
        start = ts;
      }
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  stop(): void {
    cancelAnimationFrame(this.raf);
    if (!this.playing) return;
    this.playing = false;
    this.renderButton();
  }

  private renderButton(): void {
    this.button.setAttribute('aria-label', this.playing ? this.labels.pause : this.labels.play);
    this.button.classList.toggle('playing', this.playing);
  }
}
