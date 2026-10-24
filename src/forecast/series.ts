import { SERIES_LEN, SERIES_MINUTES, type SeriesResult } from '../nowcast/protocol';
import type { MetNowcast } from '../sources/metno';
import type { ModelForecast } from '../sources/openmeteo';

export type Source = 'met' | 'radar' | 'model';

/** Per-minute series for minutes −60…+60 around nowMs (index 60 = now). Rates in mm/h, NaN = unknown. */
export interface Forecast {
  nowMs: number;
  /** Past: observed radar. Future: the best available source, gaps filled from the others. */
  primary: Float32Array;
  source: Source | null;
  /** The radar extrapolation, shown next to MET's nowcast for comparison. */
  radar: Float32Array | null;
  /** Max rain near you; the radius grows with lead time. */
  near: Float32Array | null;
  snow: Uint8Array;
}

const minuteTime = (nowMs: number, i: number) => nowMs + (i - SERIES_MINUTES) * 60_000;

/** Shift a worker series computed for another minute onto nowMs. */
export function alignSeries(s: SeriesResult, nowMs: number): Pick<SeriesResult, 'rate' | 'near' | 'snow'> {
  const shift = Math.round((nowMs - s.nowMs) / 60_000);
  if (shift === 0) return s;
  const rate = new Float32Array(SERIES_LEN).fill(NaN);
  const near = new Float32Array(SERIES_LEN).fill(NaN);
  const snow = new Uint8Array(SERIES_LEN);
  for (let i = 0; i < SERIES_LEN; i++) {
    const j = i + shift;
    if (j < 0 || j >= SERIES_LEN) continue;
    rate[i] = s.rate[j];
    near[i] = s.near[j];
    snow[i] = s.snow[j];
  }
  return { rate, near, snow };
}

/** MET's 5-minute instantaneous rates, linearly interpolated to minutes. */
export function metSeries(met: MetNowcast, nowMs: number): Float32Array {
  const out = new Float32Array(SERIES_LEN).fill(NaN);
  const p = met.points;
  if (met.radarCoverage !== 'ok' || p.length < 2) return out;
  for (let i = 0; i < SERIES_LEN; i++) {
    const t = minuteTime(nowMs, i);
    if (t < p[0].t - 5 * 60_000 || t > p[p.length - 1].t) continue;
    if (t <= p[0].t) {
      out[i] = p[0].rate;
      continue;
    }
    let k = 0;
    while (p[k + 1].t < t) k++;
    const f = (t - p[k].t) / (p[k + 1].t - p[k].t);
    out[i] = p[k].rate + (p[k + 1].rate - p[k].rate) * f;
  }
  return out;
}

export function modelSeries(model: ModelForecast, nowMs: number): { rate: Float32Array; snow: Uint8Array } {
  const rate = new Float32Array(SERIES_LEN).fill(NaN);
  const snow = new Uint8Array(SERIES_LEN);
  for (let i = 0; i < SERIES_LEN; i++) {
    const t = minuteTime(nowMs, i);
    const iv = model.intervals.find((v) => t > v.start && t <= v.end);
    if (iv) {
      rate[i] = iv.rate;
      snow[i] = iv.snow ? 1 : 0;
    }
  }
  return { rate, snow };
}

/** Share of minutes now…+30 that a series covers. */
function coverage(s: Float32Array | null | undefined): number {
  if (!s) return 0;
  let n = 0;
  for (let i = SERIES_MINUTES; i <= SERIES_MINUTES + 30; i++) if (Number.isFinite(s[i])) n++;
  return n / 31;
}

export function mergeForecast(
  nowMs: number,
  radar: Pick<SeriesResult, 'rate' | 'near' | 'snow'> | null,
  met: Float32Array | null,
  model: { rate: Float32Array; snow: Uint8Array } | null,
): Forecast {
  const candidates: [Source, Float32Array | null | undefined][] = [['met', met], ['radar', radar?.rate], ['model', model?.rate]];
  const source = candidates.find(([, s]) => coverage(s) >= 0.8)?.[0] ?? null;
  const ordered = [...candidates].sort(([a], [b]) => (a === source ? -1 : b === source ? 1 : 0));
  const primary = new Float32Array(SERIES_LEN).fill(NaN);
  for (let i = 0; i < SERIES_LEN; i++) {
    if (i < SERIES_MINUTES) {
      primary[i] = radar?.rate[i] ?? NaN; // the past is what the radar saw
      continue;
    }
    for (const [, s] of ordered) {
      if (s && Number.isFinite(s[i])) {
        primary[i] = s[i];
        break;
      }
    }
  }
  const snow = radar?.snow.some((v) => v) ? radar.snow : model?.snow ?? new Uint8Array(SERIES_LEN);
  return { nowMs, primary, source, radar: radar?.rate ?? null, near: radar?.near ?? null, snow };
}

/** Total precipitation in mm over minutes [from, to) of a series (unknown minutes count as dry). */
export function accumulatedMm(rate: Float32Array, from: number, to: number): number {
  let mm = 0;
  for (let i = Math.max(0, from); i < Math.min(rate.length, to); i++) if (Number.isFinite(rate[i])) mm += rate[i] / 60;
  return mm;
}
