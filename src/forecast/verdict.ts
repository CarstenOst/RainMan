export type Intensity = 'drizzle' | 'light' | 'moderate' | 'heavy';

export type Verdict =
  | { kind: 'unknown' }
  /** Go now. dryMinutes > 60 means dry for the whole hour. */
  | { kind: 'dry'; dryMinutes: number; caution: boolean }
  /** Go now: only a few drops on the walk. */
  | { kind: 'drizzle'; walkMm: number; caution: boolean }
  /** Wait leaveIn minutes for a dry window of dryMinutes (> 60 − leaveIn: dry for the rest of the hour). */
  | { kind: 'wait'; leaveIn: number; dryMinutes: number; caution: boolean }
  /** No dry window this hour; leaveIn is the least wet departure. */
  | { kind: 'wet'; leaveIn: number; walkMm: number; totalMm: number; intensity: Intensity; snow: boolean };

export interface VerdictInput {
  /** mm/h for minutes 0 (now) … 60. NaN = unknown. */
  rate: Float32Array;
  /** Max rain within a lead-time-dependent radius, same indexing. */
  near?: Float32Array | null;
  snow?: Uint8Array | null;
  walkMinutes: number;
  /** Rates below this count as dry, mm/h. */
  threshold: number;
}

const HORIZON = 60;
const BARELY_WET_MM = 0.1;

export const intensityOf = (rate: number): Intensity =>
  rate < 0.5 ? 'drizzle' : rate < 2.5 ? 'light' : rate < 7.5 ? 'moderate' : 'heavy';

export function decide({ rate, near, snow, walkMinutes: walk, threshold }: VerdictInput): Verdict {
  const n = Math.min(rate.length, HORIZON + 1);
  let known = 0;
  for (let i = 0; i < Math.min(walk, n); i++) if (Number.isFinite(rate[i])) known++;
  if (known < walk / 2) return { kind: 'unknown' };

  const r = (i: number) => (Number.isFinite(rate[i]) ? rate[i] : 0);
  const wet = (i: number) => r(i) >= threshold;
  const walkMm = (d: number) => {
    let mm = 0;
    for (let i = d; i < d + walk; i++) mm += r(i) / 60;
    return mm;
  };
  const showersNear = (d: number) => {
    if (!near) return false;
    for (let i = d; i < Math.min(n, d + walk); i++) if (near[i] >= threshold) return true;
    return false;
  };
  const dryRun = (d: number) => {
    let end = d;
    while (end < n && !wet(end)) end++;
    return end >= n ? HORIZON + 1 - d : end - d;
  };

  const dryNow = dryRun(0);
  if (dryNow >= walk) return { kind: 'dry', dryMinutes: dryNow, caution: showersNear(0) };
  const nowMm = walkMm(0);
  if (nowMm < BARELY_WET_MM) return { kind: 'drizzle', walkMm: nowMm, caution: showersNear(0) };

  for (let d = 1; d + walk <= n; d++) {
    if (!wet(d) && dryRun(d) >= walk) return { kind: 'wait', leaveIn: d, dryMinutes: dryRun(d), caution: showersNear(d) };
  }

  let best = 0, bestMm = Infinity;
  for (let d = 0; d + walk <= n; d++) {
    const mm = walkMm(d);
    if (mm < bestMm - 1e-9) {
      bestMm = mm;
      best = d;
    }
  }
  let peak = 0, snowy = 0, totalMm = 0;
  for (let i = best; i < best + walk; i++) {
    peak = Math.max(peak, r(i));
    if (snow?.[i]) snowy++;
  }
  for (let i = 0; i < HORIZON; i++) totalMm += r(i) / 60;
  return { kind: 'wet', leaveIn: best, walkMm: bestMm, totalMm, intensity: intensityOf(peak), snow: snowy > walk / 2 };
}
