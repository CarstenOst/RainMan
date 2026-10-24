import type { LngLat } from '../geo';

const FORECAST_URL = 'https://api.open-meteo.com/v1/forecast';

export interface ModelForecast {
  /** Precipitation per 15-minute interval, as a rate in mm/h. */
  intervals: { start: number; end: number; rate: number; snow: boolean }[];
}

/** Weather-model fallback (not radar) for places without radar coverage. */
export async function fetchModelForecast(p: LngLat, signal?: AbortSignal): Promise<ModelForecast> {
  const url = `${FORECAST_URL}?latitude=${p.lat.toFixed(3)}&longitude=${p.lng.toFixed(3)}` +
    '&minutely_15=precipitation,snowfall&past_minutely_15=5&forecast_minutely_15=6&timeformat=unixtime';
  const res = await fetch(url, { signal });
  if (!res.ok) throw new Error(`Open-Meteo: HTTP ${res.status}`);
  const json = (await res.json()) as {
    minutely_15?: { time: number[]; precipitation: (number | null)[]; snowfall?: (number | null)[] };
  };
  const m = json.minutely_15;
  if (!m) throw new Error('Open-Meteo: no 15-minute data');
  // each value is the total of the preceding 15 minutes
  return {
    intervals: m.time.map((t, i) => ({
      start: (t - 900) * 1000,
      end: t * 1000,
      rate: (m.precipitation[i] ?? NaN) * 4,
      snow: (m.snowfall?.[i] ?? 0) > 0,
    })),
  };
}
