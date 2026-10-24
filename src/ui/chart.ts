import { SERIES_MINUTES } from '../nowcast/protocol';
import { rateColor } from '../radar/palette';

export interface ChartData {
  /** mm/h per minute, index 60 = now. */
  primary: Float32Array;
  /** Radar extrapolation drawn as a dashed line when the bars come from another source. */
  secondary: Float32Array | null;
  near: Float32Array | null;
  snow: Uint8Array;
  threshold: number;
  /** Suggested walk, in minutes from now. */
  walk: { start: number; minutes: number; dry: boolean } | null;
  totalLabel: string;
}

const PAD = 11; // half the scrubber thumb, so minute positions line up with the range input
const HEIGHT = 96;
const TOP = 18;
const BASE = 88;
const SPAN = 2 * SERIES_MINUTES;

const escapeXml = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);

/** Log-like height so drizzle is visible and downpours still fit: 0.2 mm/h ≈ 21%, 2 ≈ 57%, 20 = 100%. */
const barHeight = (rate: number) => (BASE - TOP) * Math.min(1, Math.log1p(rate / 0.1) / Math.log1p(200));

export class Chart {
  private width = 0;
  private data: ChartData | null = null;
  private readonly content: SVGGElement;
  private readonly cursor: SVGGElement;
  private cursorMinute = 0;

  constructor(svg: SVGSVGElement, onScrub: (minute: number) => void) {
    svg.setAttribute('height', String(HEIGHT));
    svg.innerHTML = `<g></g><g class="cursor"><line y1="${TOP - 6}" y2="${BASE}"/><circle cy="${BASE}" r="4.5"/></g>`;
    this.content = svg.firstElementChild as SVGGElement;
    this.cursor = svg.lastElementChild as SVGGElement;
    new ResizeObserver(() => {
      this.width = svg.clientWidth;
      this.draw();
      this.setCursor(this.cursorMinute);
    }).observe(svg);

    const scrub = (e: PointerEvent) => {
      const rect = svg.getBoundingClientRect();
      const f = (e.clientX - rect.left - PAD) / Math.max(1, rect.width - 2 * PAD);
      onScrub(Math.max(-SERIES_MINUTES, Math.min(SERIES_MINUTES, f * SPAN - SERIES_MINUTES)));
    };
    svg.addEventListener('pointerdown', (e) => {
      svg.setPointerCapture(e.pointerId);
      scrub(e);
    });
    svg.addEventListener('pointermove', (e) => {
      if (svg.hasPointerCapture(e.pointerId)) scrub(e);
    });
  }

  private x(minute: number): number {
    return PAD + ((minute + SERIES_MINUTES) / SPAN) * (this.width - 2 * PAD);
  }

  setData(data: ChartData | null): void {
    this.data = data;
    if (data) this.draw();
    else this.content.innerHTML = '';
  }

  setCursor(minute: number): void {
    this.cursorMinute = minute;
    this.cursor.setAttribute('transform', `translate(${this.x(minute).toFixed(1)},0)`);
  }

  private draw(): void {
    const d = this.data;
    if (!d || !this.width) return;
    const x = (m: number) => this.x(m).toFixed(1);
    const step = (this.width - 2 * PAD) / SPAN;
    const barW = Math.max(1, step - 0.6).toFixed(2);
    const parts: string[] = [
      `<rect class="past" x="${PAD}" y="${TOP - 6}" width="${(this.width / 2 - PAD).toFixed(1)}" height="${BASE - TOP + 6}"/>`,
      `<line class="threshold" x1="${PAD}" x2="${this.width - PAD}" y1="${(BASE - barHeight(d.threshold)).toFixed(1)}" y2="${(BASE - barHeight(d.threshold)).toFixed(1)}"/>`,
    ];

    if (d.near) {
      const pts: string[] = [];
      for (let i = SERIES_MINUTES; i < d.near.length; i++) {
        if (Number.isFinite(d.near[i])) pts.push(`${x(i - SERIES_MINUTES)},${(BASE - barHeight(d.near[i])).toFixed(1)}`);
      }
      if (pts.length > 1) parts.push(`<polygon class="near" points="${x(0)},${BASE} ${pts.join(' ')} ${pts.at(-1)!.split(',')[0]},${BASE}"/>`);
    }

    for (let i = 0; i < d.primary.length; i++) {
      const m = i - SERIES_MINUTES;
      const r = d.primary[i];
      if (!Number.isFinite(r)) {
        if (m >= 0) parts.push(`<rect class="unknown" x="${(this.x(m) - step / 2).toFixed(1)}" y="${BASE - 2}" width="${barW}" height="2"/>`);
        continue;
      }
      if (r < 0.02) continue;
      const h = barHeight(r);
      parts.push(
        `<rect${m < 0 ? ' class="observed"' : ''} x="${(this.x(m) - step / 2).toFixed(1)}" y="${(BASE - h).toFixed(1)}" width="${barW}" height="${h.toFixed(1)}" fill="${rateColor(r, d.snow[i] === 1)}"/>`,
      );
    }

    if (d.secondary) {
      // only where it shows rain: a dashed line along the baseline would read as "no data"
      const s = d.secondary;
      const wet = (i: number) => i >= SERIES_MINUTES && i < s.length && s[i] >= 0.02;
      let pts: string[] = [];
      for (let i = SERIES_MINUTES; i <= s.length; i++) {
        if (i < s.length && Number.isFinite(s[i]) && (wet(i - 1) || wet(i) || wet(i + 1))) {
          pts.push(`${x(i - SERIES_MINUTES)},${(BASE - barHeight(s[i])).toFixed(1)}`);
        } else {
          if (pts.length > 1) parts.push(`<polyline class="secondary" points="${pts.join(' ')}"/>`);
          pts = [];
        }
      }
    }

    // accumulated precipitation from now, scaled to at least 1 mm
    let total = 0;
    for (let i = SERIES_MINUTES; i < d.primary.length; i++) if (Number.isFinite(d.primary[i])) total += d.primary[i] / 60;
    if (total >= 0.05) {
      const scale = (BASE - TOP) / Math.max(1, total);
      let cum = 0;
      const pts = [`${x(0)},${BASE}`];
      for (let i = SERIES_MINUTES; i < d.primary.length; i++) {
        if (Number.isFinite(d.primary[i])) cum += d.primary[i] / 60;
        pts.push(`${x(i - SERIES_MINUTES)},${(BASE - cum * scale).toFixed(1)}`);
      }
      parts.push(`<polyline class="accumulated" points="${pts.join(' ')}"/>`);
      parts.push(`<text class="total" x="${this.width - PAD}" y="${Math.max(TOP + 8, BASE - total * scale - 4).toFixed(1)}">${escapeXml(d.totalLabel)}</text>`);
    }

    if (d.walk) {
      const x0 = this.x(d.walk.start), x1 = this.x(Math.min(SERIES_MINUTES, d.walk.start + d.walk.minutes));
      parts.push(`<rect class="walk ${d.walk.dry ? 'dry' : 'wet'}" x="${x0.toFixed(1)}" y="2" width="${Math.max(2, x1 - x0).toFixed(1)}" height="7" rx="3.5"/>`);
    }
    parts.push(`<line class="now" x1="${x(0)}" x2="${x(0)}" y1="${TOP - 6}" y2="${BASE}"/>`);
    parts.push(`<line class="base" x1="${PAD}" x2="${this.width - PAD}" y1="${BASE}" y2="${BASE}"/>`);
    this.content.innerHTML = parts.join('');
  }
}
