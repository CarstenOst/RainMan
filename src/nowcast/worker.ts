// Web Worker: fetches RainViewer tiles, decodes them to radar codes, estimates motion and
// computes the point series and reliability score. Textures are handed to the main thread.

import { type Block, GRID_PX, TILE_PX, wrapTileX, ZOOM } from '../geo';
import { codesToTexels, rgbaToCode, SNOW_BIT } from '../radar/palette';
import { decodePngToRgba, type RgbaImage } from '../radar/png';
import { despeckle } from '../radar/qc';
import { computeFlow, type FlowField, flowTexels, motionField } from './flow';
import {
  blockKey, type FrameRef, type FromWorker, SERIES_LEN, SERIES_MINUTES, type SeriesQuery, type SeriesResult,
  type Skill, type ToWorker,
} from './protocol';
import { advectSource, advectWindow, nearestCode, ratesWindow, sampleRate } from './sample';
import { neighbourhoodCsi } from './verify';

const COVERAGE_URL = 'https://tilecache.rainviewer.com/v2/coverage/0';
const SKILL_WINDOW = 320; // px around you (~200 km at 60°N) used to score recent forecasts
const MAX_NEAR_KM = 6;

interface Frame {
  codes: Uint8Array;
  field?: Float32Array; // half-resolution motion field, computed on demand
}
interface Flow {
  from: number;
  to: number;
  field: FlowField;
}

let host = '';
let block: Block | null = null;
let key = '';
let coverage: Uint8Array | null = null; // 255 = no radar coverage
const frames = new Map<number, Frame>();
const flows = new Map<number, Flow>(); // keyed by the earlier frame's time
let query: SeriesQuery | null = null;
let generation = 0;

const post = (msg: FromWorker, transfer: Transferable[] = []) => self.postMessage(msg, { transfer });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const sortedTimes = () => [...frames.keys()].sort((a, b) => a - b);

self.onmessage = (e: MessageEvent<ToWorker>) => {
  const msg = e.data;
  if (msg.type === 'sync') {
    sync(msg.host, msg.block, msg.frames, msg.query).catch((err) => post({ type: 'error', message: String(err) }));
  } else {
    query = msg.query;
    publishSeries();
    publishSkill();
  }
};

async function sync(newHost: string, newBlock: Block, refs: FrameRef[], q: SeriesQuery) {
  const gen = ++generation;
  host = newHost;
  query = q;
  if (blockKey(newBlock) !== key) {
    block = newBlock;
    key = blockKey(newBlock);
    frames.clear();
    flows.clear();
    coverage = null;
    void loadCoverage(newBlock, key);
  }

  const wanted = new Set(refs.map((r) => r.time));
  const dropped = [...frames.keys()].filter((t) => !wanted.has(t));
  for (const t of dropped) frames.delete(t);
  for (const [from, f] of flows) if (!frames.has(from) || !frames.has(f.to)) flows.delete(from);
  if (dropped.length) post({ type: 'drop', blockKey: key, times: dropped });

  // Newest pair first so the forecast is ready before the history loop.
  const newestFirst = [...refs].sort((a, b) => b.time - a.time);
  for (const batch of [newestFirst.slice(0, 2), newestFirst.slice(2)]) {
    await Promise.all(batch.filter((r) => !frames.has(r.time)).map((r) => loadFrame(r)));
    if (gen !== generation) return;
    await updateFlows(gen);
    if (gen !== generation) return;
    publishSeries();
  }
  if (!frames.size) post({ type: 'error', message: 'No radar frames could be loaded' });
  publishSkill();
}

async function fetchBytes(url: string): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt) await sleep(1500 * attempt);
    let res: Response;
    try {
      res = await fetch(url);
    } catch (err) {
      lastError = err; // network error: retry
      continue;
    }
    if (res.ok) return new Uint8Array(await res.arrayBuffer());
    lastError = new Error(`HTTP ${res.status} for ${url}`);
    if (res.status !== 429 && res.status < 500) break; // not worth retrying
  }
  throw lastError;
}

/** The four tiles of the block, fetched in parallel; `put` receives each decoded tile and its offset. */
async function loadBlockTiles(b: Block, url: (x: number, y: number) => string, put: (img: RgbaImage, ox: number, oy: number) => void) {
  await Promise.all(
    [[0, 0], [1, 0], [0, 1], [1, 1]].map(async ([dx, dy]) => {
      const img = decodePngToRgba(await fetchBytes(url(wrapTileX(b.tx0 + dx), b.ty0 + dy)));
      if (img.width !== TILE_PX || img.height !== TILE_PX) throw new Error(`unexpected tile size ${img.width}×${img.height}`);
      put(img, dx * TILE_PX, dy * TILE_PX);
    }),
  );
}

async function loadFrame(ref: FrameRef): Promise<void> {
  const b = block!;
  const k = key;
  const codes = new Uint8Array(GRID_PX * GRID_PX);
  try {
    // colour scheme 2 (Universal Blue); options 0_1 = unsmoothed (exact palette colours), snow colours on
    await loadBlockTiles(b, (x, y) => `${host}${ref.path}/${TILE_PX}/${ZOOM}/${x}/${y}/2/0_1.png`, (img, ox, oy) => {
      const d = img.data;
      let lastRgba = -1;
      let lastCode = 0;
      for (let y = 0; y < TILE_PX; y++) {
        const row = (oy + y) * GRID_PX + ox;
        for (let x = 0; x < TILE_PX; x++) {
          const s = (y * TILE_PX + x) * 4;
          if (d[s + 3] === 0) continue;
          const rgba = ((d[s] << 24) | (d[s + 1] << 16) | (d[s + 2] << 8) | d[s + 3]) >>> 0;
          if (rgba !== lastRgba) {
            lastRgba = rgba;
            lastCode = rgbaToCode(d[s], d[s + 1], d[s + 2], d[s + 3]);
          }
          codes[row + x] = lastCode;
        }
      }
    });
  } catch (err) {
    console.warn(`radar frame ${new Date(ref.time).toISOString()} skipped:`, err);
    return;
  }
  if (k !== key) return;
  const clean = despeckle(codes, GRID_PX);
  frames.set(ref.time, { codes: clean });
  const texels = codesToTexels(clean);
  post({ type: 'frame', blockKey: k, time: ref.time, data: texels }, [texels.buffer]);
}

async function loadCoverage(b: Block, k: string): Promise<void> {
  const mask = new Uint8Array(GRID_PX * GRID_PX);
  try {
    // opaque pixels mark areas without radar coverage
    await loadBlockTiles(b, (x, y) => `${COVERAGE_URL}/${TILE_PX}/${ZOOM}/${x}/${y}/0/0_0.png`, (img, ox, oy) => {
      for (let y = 0; y < TILE_PX; y++) {
        for (let x = 0; x < TILE_PX; x++) {
          if (img.data[(y * TILE_PX + x) * 4 + 3] >= 128) mask[(oy + y) * GRID_PX + ox + x] = 255;
        }
      }
    });
  } catch (err) {
    console.warn('radar coverage unavailable:', err);
    return;
  }
  if (k !== key) return;
  coverage = mask;
  const copy = mask.slice();
  post({ type: 'coverage', blockKey: k, data: copy }, [copy.buffer]);
  publishSeries();
}

async function updateFlows(gen: number): Promise<void> {
  const times = sortedTimes();
  for (let i = times.length - 1; i > 0; i--) {
    const from = times[i - 1];
    const to = times[i];
    if (flows.get(from)?.to === to) continue;
    const a = frames.get(from)!;
    const b = frames.get(to)!;
    a.field ??= motionField(a.codes, GRID_PX);
    b.field ??= motionField(b.codes, GRID_PX);
    const field = computeFlow(a.field, b.field, GRID_PX / 2);
    flows.set(from, { from, to, field });
    const data = flowTexels(field);
    post({ type: 'flow', blockKey: key, from, to, nx: field.nx, ny: field.ny, origin: field.origin, stride: field.stride, data }, [data.buffer]);
    if (i === times.length - 1) publishSeries(); // the forecast only needs the newest pair
    await sleep(0); // let a newer sync preempt the history work
    if (gen !== generation) return;
  }
}

const covered = (x: number, y: number) => {
  const i = Math.floor(x), j = Math.floor(y);
  if (i < 0 || j < 0 || i >= GRID_PX || j >= GRID_PX) return false;
  return !coverage || coverage[j * GRID_PX + i] === 0;
};

const snowAt = (codes: Uint8Array, x: number, y: number) => {
  const c = nearestCode(codes, GRID_PX, x, y);
  return c > 0 && c & SNOW_BIT ? 1 : 0;
};

/** Max of value() over a disc of radius r px around (x, y), ignoring NaN. */
function discMax(value: (x: number, y: number) => number, x: number, y: number, r: number): number {
  let best = NaN;
  const ri = Math.ceil(r);
  for (let dy = -ri; dy <= ri; dy++) {
    for (let dx = -ri; dx <= ri; dx++) {
      if (dx * dx + dy * dy > r * r) continue;
      const v = value(x + dx, y + dy);
      if (Number.isNaN(v)) continue;
      if (Number.isNaN(best) || v > best) best = v;
    }
  }
  return best;
}

function computeSeries(q: SeriesQuery): SeriesResult | null {
  const times = sortedTimes();
  if (!times.length) return null;
  const latest = times[times.length - 1];
  const newest = times.length > 1 ? flows.get(times[times.length - 2]) : undefined;
  const forecastFlow = newest?.to === latest ? newest : undefined;
  const rate = new Float32Array(SERIES_LEN).fill(NaN);
  const near = new Float32Array(SERIES_LEN).fill(NaN);
  const snow = new Uint8Array(SERIES_LEN);
  const result: SeriesResult = { nowMs: q.nowMs, rate, near, snow, latestFrame: latest, moving: !!forecastFlow };
  if (!covered(q.x, q.y)) return result; // no radar here: leave it to the other sources

  const src = new Float64Array(2);
  for (let m = -SERIES_MINUTES; m <= SERIES_MINUTES; m++) {
    const i = m + SERIES_MINUTES;
    const t = q.nowMs + m * 60_000;
    if (t >= latest) {
      const frame = frames.get(latest)!;
      const flow = forecastFlow?.field ?? null;
      const steps = forecastFlow ? (t - latest) / (forecastFlow.to - forecastFlow.from) : 0;
      const value = (x: number, y: number) => {
        advectSource(flow, x, y, steps, src);
        return covered(src[0], src[1]) ? sampleRate(frame.codes, GRID_PX, src[0], src[1]) : NaN;
      };
      rate[i] = value(q.x, q.y);
      snow[i] = snowAt(frame.codes, src[0], src[1]); // src still holds the point's upstream location
      const radiusKm = Math.min(MAX_NEAR_KM, Math.max(1 + 0.05 * Math.max(0, m), q.walkKm));
      near[i] = discMax(value, q.x, q.y, radiusKm / q.kmPerPx);
    } else if (t >= times[0]) {
      let k = 0;
      while (times[k + 1] <= t) k++;
      const t0 = times[k], t1 = times[k + 1];
      const alpha = (t - t0) / (t1 - t0);
      const f = flows.get(t0);
      const flow = f?.to === t1 ? f.field : null;
      const a = frames.get(t0)!, b = frames.get(t1)!;
      // motion-compensated interpolation between the two observed frames
      advectSource(flow, q.x, q.y, alpha, src);
      const ra = sampleRate(a.codes, GRID_PX, src[0], src[1]);
      advectSource(flow, q.x, q.y, alpha - 1, src);
      const rb = sampleRate(b.codes, GRID_PX, src[0], src[1]);
      rate[i] = near[i] = (1 - alpha) * ra + alpha * rb;
      snow[i] = snowAt(alpha < 0.5 ? a.codes : b.codes, q.x, q.y);
    }
  }
  return result;
}

function publishSeries() {
  if (!query) return;
  const series = computeSeries(query);
  if (!series) return;
  post({ type: 'series', blockKey: key, series }, [series.rate.buffer, series.near.buffer, series.snow.buffer]);
}

/** Score 30-minute forecasts issued from earlier frames against what the radar later saw near you. */
function publishSkill() {
  if (!query) return;
  const times = sortedTimes();
  const w = SKILL_WINDOW;
  const x0 = Math.max(0, Math.min(GRID_PX - w, Math.round(query.x) - w / 2));
  const y0 = Math.max(0, Math.min(GRID_PX - w, Math.round(query.y) - w / 2));
  let csi = 0, persistence = 0, observed = 0, n = 0;
  for (const origin of [times.length - 4, times.length - 5]) {
    if (origin < 1) continue;
    const f = flows.get(times[origin - 1]);
    if (!f || f.to !== times[origin]) continue;
    const start = frames.get(times[origin])!.codes;
    const target = frames.get(times[origin + 3])!.codes;
    const steps = (times[origin + 3] - times[origin]) / (f.to - f.from);
    const obs = ratesWindow(target, GRID_PX, x0, y0, w, w);
    const fc = neighbourhoodCsi(advectWindow(start, GRID_PX, f.field, steps, x0, y0, w, w), obs, w, w, query.threshold, 3);
    const pe = neighbourhoodCsi(ratesWindow(start, GRID_PX, x0, y0, w, w), obs, w, w, query.threshold, 3);
    if (Number.isNaN(fc.csi)) continue;
    csi += fc.csi;
    persistence += Number.isNaN(pe.csi) ? 0 : pe.csi;
    observed += fc.observed;
    n++;
  }
  const skill: Skill | null = n ? { csi: csi / n, persistence: persistence / n, observed: observed / n } : null;
  if (n || times.length >= 6) post({ type: 'skill', blockKey: key, skill });
}
