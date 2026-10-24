import type { LngLat } from '../geo';

const NOWCAST_URL = 'https://api.met.no/weatherapi/nowcast/2.0/complete';

export interface MetNowcast {
  /** "ok", "temporarily unavailable" or "no coverage". */
  radarCoverage: string;
  /** Instantaneous precipitation rate (mm/h) every 5 minutes, about 2 h ahead. */
  points: { t: number; rate: number }[];
  /** Don't ask again before this (from the Expires header), ms since epoch. */
  expiresMs: number;
}

/** Rough extent of MET Norway's nowcast (Norway, Sweden, Finland, Denmark). */
export const inMetDomain = (p: LngLat) => p.lat >= 54 && p.lat <= 72 && p.lng >= 3 && p.lng <= 32;

interface NowcastJson {
  properties?: {
    meta?: { radar_coverage?: string };
    timeseries?: { time: string; data?: { instant?: { details?: { precipitation_rate?: number } } } }[];
  };
}

/**
 * MET's terms let low-volume sites call the API straight from the browser with simple requests:
 * no custom headers (CORS preflights are not supported) and the browser's Origin header as
 * identification. The browser cache honours Expires/Last-Modified, as the terms ask.
 */
export async function fetchMetNowcast(p: LngLat, signal?: AbortSignal): Promise<MetNowcast | null> {
  // 3 decimals ≈ 100 m: plenty for a nowcast, and the terms cap requests at 4
  const res = await fetch(`${NOWCAST_URL}?lat=${p.lat.toFixed(3)}&lon=${p.lng.toFixed(3)}`, { signal });
  if (res.status === 400 || res.status === 404 || res.status === 422) return null; // outside the domain
  if (!res.ok) throw new Error(`MET nowcast: HTTP ${res.status}`);
  const json = (await res.json()) as NowcastJson;
  const expires = Date.parse(res.headers.get('Expires') ?? '');
  const points: MetNowcast['points'] = [];
  for (const step of json.properties?.timeseries ?? []) {
    const rate = step.data?.instant?.details?.precipitation_rate;
    if (typeof rate === 'number') points.push({ t: Date.parse(step.time), rate });
  }
  return {
    radarCoverage: json.properties?.meta?.radar_coverage ?? 'unknown',
    points,
    expiresMs: Number.isFinite(expires) ? expires : Date.now() + 5 * 60_000,
  };
}
