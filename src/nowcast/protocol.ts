import type { Block } from '../geo';

export interface FrameRef {
  /** Observation time, ms since epoch. */
  time: number;
  /** RainViewer path, e.g. /v2/radar/fae4f3db23c2 */
  path: string;
}

export interface SeriesQuery {
  /** Minute-aligned "now" the series is computed for, ms since epoch. */
  nowMs: number;
  /** Your location in continuous grid coordinates. */
  x: number;
  y: number;
  kmPerPx: number;
  /** Distance to the store, km (0 if none): the "rain nearby" radius never shrinks below it. */
  walkKm: number;
  /** Dry/wet threshold, mm/h (used by the reliability score). */
  threshold: number;
}

export type ToWorker =
  | { type: 'sync'; host: string; block: Block; frames: FrameRef[]; query: SeriesQuery }
  | { type: 'query'; query: SeriesQuery };

/** Series cover minutes −60…+60 around query.nowMs; index 60 is "now". */
export const SERIES_MINUTES = 60;
export const SERIES_LEN = 2 * SERIES_MINUTES + 1;

export interface SeriesResult {
  nowMs: number;
  /** Rain rate at your location, mm/h; NaN where unknown (no radar, or rain coming from outside the grid). */
  rate: Float32Array;
  /** Max rain rate within a radius that grows with lead time (forecast uncertainty), mm/h. */
  near: Float32Array;
  /** 1 where the precipitation at your location is snow. */
  snow: Uint8Array;
  /** Time of the newest radar frame used. */
  latestFrame: number;
  /** Whether a motion field was available (otherwise the forecast is persistence). */
  moving: boolean;
}

export interface Skill {
  /** Neighbourhood CSI of 30-minute forecasts issued earlier, verified against later frames near you. */
  csi: number;
  persistence: number;
  /** Number of rainy pixels the score is based on; small values mean "not enough rain to judge". */
  observed: number;
}

export type FromWorker =
  | { type: 'coverage'; blockKey: string; data: Uint8Array }
  | { type: 'frame'; blockKey: string; time: number; data: Uint8Array }
  | { type: 'drop'; blockKey: string; times: number[] }
  | { type: 'flow'; blockKey: string; from: number; to: number; nx: number; ny: number; origin: number; stride: number; data: Float32Array }
  | { type: 'series'; blockKey: string; series: SeriesResult }
  | { type: 'skill'; blockKey: string; skill: Skill | null }
  | { type: 'error'; message: string };

export const blockKey = (b: Block) => `${b.tx0}/${b.ty0}`;
