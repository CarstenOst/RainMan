import type { FrameRef } from '../nowcast/protocol';

const INDEX_URL = 'https://api.rainviewer.com/public/weather-maps.json';

export interface RadarIndex {
  host: string;
  /** Past radar frames, oldest first (2 h, 10-minute steps). */
  frames: FrameRef[];
  /** When RainViewer generated the index, ms since epoch (used to detect a wrong device clock). */
  generatedMs: number;
}

export async function fetchRadarIndex(signal?: AbortSignal): Promise<RadarIndex> {
  const res = await fetch(INDEX_URL, { signal, cache: 'no-store' });
  if (!res.ok) throw new Error(`RainViewer: HTTP ${res.status}`);
  const json = (await res.json()) as {
    host?: string;
    generated?: number;
    radar?: { past?: { time: number; path: string }[] };
  };
  const past = json.radar?.past ?? [];
  if (!json.host || !past.length) throw new Error('RainViewer: no radar frames');
  return {
    host: json.host,
    frames: past.map((f) => ({ time: f.time * 1000, path: f.path })).sort((a, b) => a.time - b.time),
    generatedMs: (json.generated ?? 0) * 1000,
  };
}
