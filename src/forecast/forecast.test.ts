import { describe, expect, it } from 'vitest';
import { SERIES_LEN, SERIES_MINUTES, type SeriesResult } from '../nowcast/protocol';
import { accumulatedMm, alignSeries, mergeForecast, metSeries, modelSeries } from './series';
import { decide } from './verdict';

/** 61-minute future series from (start, end, rate) spans. */
const future = (...spans: [number, number, number][]) => {
  const s = new Float32Array(61);
  for (const [a, b, v] of spans) s.fill(v, a, b);
  return s;
};
const base = { walkMinutes: 15, threshold: 0.2 };

describe('decide', () => {
  it('says go now when the walk stays dry', () => {
    expect(decide({ ...base, rate: future() })).toEqual({ kind: 'dry', dryMinutes: 61, caution: false });
    expect(decide({ ...base, rate: future([25, 61, 2]) })).toMatchObject({ kind: 'dry', dryMinutes: 25 });
  });

  it('warns when showers are close even if the point stays dry', () => {
    expect(decide({ ...base, rate: future(), near: future([5, 10, 1]) })).toMatchObject({ kind: 'dry', caution: true });
  });

  it('accepts a few drops instead of waiting', () => {
    expect(decide({ ...base, rate: future([0, 3, 0.3]) })).toMatchObject({ kind: 'drizzle' });
  });

  it('finds the first dry window long enough for the walk', () => {
    const v = decide({ ...base, rate: future([0, 12, 3], [30, 40, 3]) });
    expect(v).toEqual({ kind: 'wait', leaveIn: 12, dryMinutes: 18, caution: false });
  });

  it('picks the least wet departure when the whole hour is wet', () => {
    const v = decide({ ...base, rate: future([0, 61, 3], [20, 35, 1]) });
    expect(v).toMatchObject({ kind: 'wet', leaveIn: 20, intensity: 'light' });
    if (v.kind === 'wet') {
      expect(v.walkMm).toBeCloseTo(0.25, 6);
      expect(v.totalMm).toBeCloseTo((45 * 3 + 15 * 1) / 60, 6);
    }
  });

  it('gives up when the walk window is mostly unknown', () => {
    expect(decide({ ...base, rate: new Float32Array(61).fill(NaN) })).toEqual({ kind: 'unknown' });
  });
});

describe('series helpers', () => {
  const now = Date.UTC(2026, 9, 24, 14, 0);

  it('interpolates MET 5-minute rates to minutes', () => {
    const s = metSeries({ radarCoverage: 'ok', expiresMs: 0, points: [{ t: now, rate: 0 }, { t: now + 300_000, rate: 1 }] }, now);
    expect(s[SERIES_MINUTES]).toBe(0);
    expect(s[SERIES_MINUTES + 2]).toBeCloseTo(0.4, 6);
    expect(s[SERIES_MINUTES + 5]).toBe(1);
    expect(s[SERIES_MINUTES + 6]).toBeNaN();
  });

  it('ignores MET data without radar coverage', () => {
    const s = metSeries({ radarCoverage: 'no coverage', expiresMs: 0, points: [{ t: now, rate: 1 }, { t: now + 300_000, rate: 1 }] }, now);
    expect(s.every(Number.isNaN)).toBe(true);
  });

  it('spreads 15-minute model totals over their interval', () => {
    const m = modelSeries({ intervals: [{ start: now, end: now + 900_000, rate: 2, snow: true }] }, now);
    expect(m.rate[SERIES_MINUTES]).toBeNaN();
    expect(m.rate[SERIES_MINUTES + 1]).toBe(2);
    expect(m.rate[SERIES_MINUTES + 15]).toBe(2);
    expect(m.snow[SERIES_MINUTES + 15]).toBe(1);
  });

  it('shifts worker series computed a minute ago', () => {
    const rate = Float32Array.from({ length: SERIES_LEN }, (_, i) => i);
    const s: SeriesResult = { nowMs: now - 60_000, rate, near: rate, snow: new Uint8Array(SERIES_LEN), latestFrame: 0, moving: true };
    expect(alignSeries(s, now).rate[SERIES_MINUTES]).toBe(SERIES_MINUTES + 1);
  });

  it('prefers MET for the future and keeps radar for the past', () => {
    const radar = { rate: new Float32Array(SERIES_LEN).fill(1), near: new Float32Array(SERIES_LEN).fill(1), snow: new Uint8Array(SERIES_LEN) };
    const met = new Float32Array(SERIES_LEN).fill(NaN).fill(5, SERIES_MINUTES);
    const f = mergeForecast(now, radar, met, null);
    expect(f.source).toBe('met');
    expect(f.primary[0]).toBe(1);
    expect(f.primary[SERIES_MINUTES + 10]).toBe(5);
    expect(mergeForecast(now, radar, null, null).source).toBe('radar');
  });

  it('accumulates mm from mm/h per minute', () => {
    expect(accumulatedMm(new Float32Array(60).fill(6), 0, 30)).toBeCloseTo(3, 6);
  });
});
