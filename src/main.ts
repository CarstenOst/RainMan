import 'maplibre-gl/dist/maplibre-gl.css';
import './styles.css';
import { AttributionControl, Map as MapLibreMap, Marker, setWorkerUrl } from 'maplibre-gl';
import maplibreWorkerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import { Buses } from './bus/buses';
import { accumulatedMm, alignSeries, type Forecast, mergeForecast, metSeries, modelSeries } from './forecast/series';
import { decide, type Verdict } from './forecast/verdict';
import { type Block, blockFor, blockLngLatBounds, distanceKm, kmPerPx, type LngLat, sameBlock, toGrid } from './geo';
import { clock, lang, mm, num, type Reliability, t } from './i18n';
import { blockKey, type FromWorker, SERIES_MINUTES, type SeriesQuery, type SeriesResult, type Skill, type ToWorker } from './nowcast/protocol';
import { RadarLayer } from './render/radarLayer';
import { fetchMetNowcast, inMetDomain, type MetNowcast } from './sources/metno';
import { fetchModelForecast, type ModelForecast } from './sources/openmeteo';
import { fetchRadarIndex, type RadarIndex } from './sources/rainviewer';
import { load, save } from './storage';
import { Chart } from './ui/chart';
import { Locator } from './ui/locator';
import { Timeline } from './ui/timeline';

const DEFAULT_HOME: LngLat = { lng: 10.7522, lat: 59.9139 }; // Oslo
const HISTORY_FRAMES = 8; // 70 min of radar fills the −60 min end of the timeline
const WALKS = [10, 15, 20, 30];
const THRESHOLDS = [0.1, 0.2, 0.5];
const styleUrl = (dark: boolean) => `https://tiles.openfreemap.org/styles/${dark ? 'dark' : 'positron'}`;

const BUS_ZOOM = 13;

const isPoint = (v: unknown): v is LngLat =>
  typeof v === 'object' && v !== null && Number.isFinite((v as LngLat).lng) && Math.abs((v as LngLat).lat) <= 85;
const oneOf = (options: number[]) => (v: unknown): v is number => typeof v === 'number' && options.includes(v);
const $ = <T extends Element = HTMLElement>(id: string) => document.getElementById(id) as unknown as T;

const state = {
  home: load('home', isPoint),
  store: load('store', isPoint),
  walk: load('walk', oneOf(WALKS)) ?? 15,
  threshold: load('threshold', oneOf(THRESHOLDS)) ?? 0.2,
  bus: load('bus', (v): v is boolean => typeof v === 'boolean') ?? false,
  block: null as Block | null,
  index: null as RadarIndex | null,
  radarError: false,
  series: null as SeriesResult | null,
  skill: null as Skill | null,
  met: null as MetNowcast | null,
  model: null as ModelForecast | null,
  forecast: null as Forecast | null,
  latestFrame: 0,
  frameCount: 0,
  clockOffset: 0,
  mode: 'idle' as 'idle' | 'home' | 'store',
  autoplayed: false,
};
const now = () => Date.now() + state.clockOffset;
const minuteNow = () => Math.floor(now() / 60_000) * 60_000;

// --- map ---------------------------------------------------------------------------------------

// MapLibre derives its worker URL from its own module URL at runtime, which bundling breaks
setWorkerUrl(maplibreWorkerUrl);

const darkScheme = matchMedia('(prefers-color-scheme: dark)');
const start = state.home ?? DEFAULT_HOME;
const map = new MapLibreMap({
  container: 'map',
  style: styleUrl(darkScheme.matches),
  center: [start.lng, start.lat],
  zoom: state.bus ? BUS_ZOOM : 8.5,
  minZoom: 5,
  maxZoom: 16, // street level for buses; the radar is just coarser up there
  attributionControl: false,
  dragRotate: false,
  pitchWithRotate: false,
});
map.touchZoomRotate.disableRotation();
map.addControl(
  new AttributionControl({
    // collapses to an (i) button on narrow screens
    customAttribution: [
      '<a href="https://www.rainviewer.com/" target="_blank" rel="noopener">RainViewer</a>',
      '<a href="https://www.met.no/en" target="_blank" rel="noopener">MET Norway</a> (CC BY 4.0)',
      '<a href="https://entur.no/" target="_blank" rel="noopener">Entur</a> (NLOD)',
    ],
  }),
);
const layer = new RadarLayer();
map.on('style.load', () => {
  if (map.getLayer(layer.id)) return;
  const firstSymbol = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;
  map.addLayer(layer, firstSymbol); // under the place names
});
darkScheme.addEventListener('change', (e) => map.setStyle(styleUrl(e.matches), { diff: false }));

const markerElement = (cls: string) => {
  const el = document.createElement('div');
  el.className = cls;
  return el;
};
const homeMarker = new Marker({ element: markerElement('marker-home'), draggable: true });
const storeMarker = new Marker({ element: markerElement('marker-store'), draggable: true, anchor: 'bottom' });
homeMarker.on('dragend', () => setHome(homeMarker.getLngLat(), false));
storeMarker.on('dragend', () => setStore(storeMarker.getLngLat()));
map.on('click', (e) => {
  if (state.mode === 'home') setHome(e.lngLat, false);
  else if (state.mode === 'store') setStore(e.lngLat);
  else return;
  setMode('idle');
});
// on a computer, the quickest way to say where you are
map.on('contextmenu', (e) => {
  e.originalEvent.preventDefault(); // no browser menu
  setHome(e.lngLat, false);
  setMode('idle');
});

const buses = new Buses(
  map,
  {
    sheet: $('bus-sheet'),
    main: $('bus-main'),
    title: $('bus-title'),
    from: $('bus-from'),
    stop: $<HTMLSelectElement>('bus-stop'),
    favorites: $('bus-favs'),
    favoriteForm: {
      root: $('fav-form'),
      input: $<HTMLInputElement>('fav-search'),
      results: $<HTMLUListElement>('fav-results'),
      note: $('fav-note'),
      cancel: $<HTMLButtonElement>('fav-cancel'),
    },
    favoriteSummary: $('fav-summary'),
    favoriteSummaryText: $('fav-summary-text'),
    favoriteRemove: $<HTMLButtonElement>('fav-remove'),
    myBuses: $('my-buses'),
    myBusesTitle: $('my-buses-title'),
    myBusList: $<HTMLUListElement>('my-bus-list'),
    picks: $('bus-picks'),
    where: $('bus-where'),
    hint: $('bus-hint'),
    list: $<HTMLUListElement>('bus-dests'),
    status: $('bus-status'),
    credit: $('bus-credit'),
    trip: {
      root: $('trip'),
      back: $<HTMLButtonElement>('trip-back'),
      line: $('trip-line'),
      destination: $('trip-dest'),
      summary: $('trip-summary'),
      stops: $<HTMLOListElement>('trip-stops'),
    },
  },
  { now: () => now(), tryGps: () => void quietGps() },
);

function setBus(on: boolean) {
  state.bus = on;
  save('bus', on);
  $('app').classList.toggle('bus-on', on);
  $('btn-bus').setAttribute('aria-pressed', String(on));
  buses.setEnabled(on);
  if (on && state.home && map.getZoom() < BUS_ZOOM - 1) map.easeTo({ center: [state.home.lng, state.home.lat], zoom: BUS_ZOOM });
}

const locator = new Locator(
  {
    panel: $('locator'),
    toggle: $('btn-locate'),
    input: $<HTMLInputElement>('place-search'),
    results: $<HTMLUListElement>('place-results'),
    message: $('locator-message'),
    gps: $<HTMLButtonElement>('btn-gps'),
    pick: $<HTMLButtonElement>('btn-pick'),
  },
  {
    near: () => state.home,
    place: (p) => setHome(p, true),
    gps: () => locate(),
    pickOnMap: () => setMode('home'),
  },
);

// --- nowcast worker ----------------------------------------------------------------------------

const worker = new Worker(new URL('./nowcast/worker.ts', import.meta.url), { type: 'module' });
worker.onerror = (e) => console.error('nowcast worker failed', e);
worker.onmessage = (e: MessageEvent<FromWorker>) => {
  const msg = e.data;
  if (msg.type === 'error') {
    console.warn(msg.message);
    state.radarError = true;
    return renderStatus();
  }
  if (!state.block || msg.blockKey !== blockKey(state.block)) return; // from a previous location
  switch (msg.type) {
    case 'coverage':
      layer.setCoverage(msg.data);
      break;
    case 'frame':
      layer.setFrame(msg.time, msg.data);
      state.latestFrame = Math.max(state.latestFrame, msg.time);
      state.frameCount++;
      renderStatus();
      break;
    case 'drop':
      layer.dropFrames(msg.times);
      state.frameCount -= msg.times.length;
      break;
    case 'flow':
      layer.setFlow({ from: msg.from, to: msg.to, nx: msg.nx, ny: msg.ny, origin: msg.origin, stride: msg.stride, data: msg.data });
      break;
    case 'series':
      state.series = msg.series;
      render();
      maybeAutoplay();
      break;
    case 'skill':
      state.skill = msg.skill;
      renderMeta();
      break;
  }
};

function seriesQuery(): SeriesQuery | null {
  if (!state.home || !state.block) return null;
  const { x, y } = toGrid(state.block, state.home);
  return {
    nowMs: minuteNow(), x, y,
    kmPerPx: kmPerPx(state.home.lat),
    walkKm: state.store ? distanceKm(state.home, state.store) : 0,
    threshold: state.threshold,
  };
}

function syncRadar() {
  const query = seriesQuery();
  if (!query || !state.index || !state.block) return;
  const msg: ToWorker = { type: 'sync', host: state.index.host, block: state.block, frames: state.index.frames.slice(-HISTORY_FRAMES), query };
  worker.postMessage(msg);
}

function sendQuery() {
  const query = seriesQuery();
  if (query) worker.postMessage({ type: 'query', query } satisfies ToWorker);
}

// --- places ------------------------------------------------------------------------------------

/** `gps`: the spot is a fix from this visit, not stored, searched or picked. */
function setHome(p: LngLat, fly: boolean, gps = false) {
  const home = { lng: p.lng, lat: p.lat };
  state.home = home;
  save('home', home);
  homeMarker.setLngLat([home.lng, home.lat]).addTo(map);
  const block = blockFor(home);
  if (!sameBlock(block, state.block)) {
    Object.assign(state, { block, series: null, skill: null, latestFrame: 0, frameCount: 0, autoplayed: false });
    layer.setBlock(block);
    map.setMaxBounds(blockLngLatBounds(block)); // the radar is only computed inside this block
  }
  if (fly) map.easeTo({ center: [home.lng, home.lat], zoom: Math.max(map.getZoom(), buses.on ? BUS_ZOOM : 8.5) });
  buses.setHome(home, gps);
  state.met = state.model = null;
  syncRadar();
  void refreshPoint();
  render();
}

function setStore(p: LngLat | null) {
  state.store = p && { lng: p.lng, lat: p.lat };
  save('store', state.store);
  if (state.store) storeMarker.setLngLat([state.store.lng, state.store.lat]).addTo(map);
  else storeMarker.remove();
  $('btn-store').setAttribute('aria-pressed', String(!!state.store));
  sendQuery();
}

function setMode(mode: typeof state.mode, message?: string) {
  state.mode = mode;
  $('hint').hidden = mode === 'idle';
  $('hint-text').textContent = message ?? (mode === 'home' ? t.tapHome : t.tapStore);
  const action = $<HTMLButtonElement>('hint-action');
  action.hidden = mode === 'home' && !state.home;
  action.textContent = mode === 'store' && state.store ? t.removeStore : t.cancel;
  map.getCanvas().style.cursor = mode === 'idle' ? '' : 'crosshair';
}

function locate() {
  if (!navigator.geolocation) return failLocate();
  navigator.geolocation.getCurrentPosition(
    (pos) => {
      setHome({ lng: pos.coords.longitude, lat: pos.coords.latitude }, true, true);
      if (state.mode === 'home') setMode('idle');
    },
    failLocate,
    { enableHighAccuracy: false, timeout: 10_000, maximumAge: 5 * 60_000 },
  );
}

/** A GPS fix only if the browser already allows it: a favorite never triggers a permission prompt. */
async function quietGps() {
  try {
    if ((await navigator.permissions.query({ name: 'geolocation' })).state !== 'granted') return;
  } catch {
    return; // no Permissions API: can't tell without asking
  }
  navigator.geolocation.getCurrentPosition(
    (pos) => setHome({ lng: pos.coords.longitude, lat: pos.coords.latitude }, false, true),
    () => {}, // keep the favorite's saved stop
    { enableHighAccuracy: false, timeout: 10_000, maximumAge: 2 * 60_000 },
  );
}

function failLocate() {
  if (!state.home) setHome(DEFAULT_HOME, true);
  locator.open(t.noLocation);
}

// --- data refresh ------------------------------------------------------------------------------

let indexTimer: ReturnType<typeof setTimeout> | undefined;
async function refreshIndex() {
  clearTimeout(indexTimer);
  if (document.hidden && state.index) return; // no polling in the background; visibilitychange resumes
  try {
    const index = await fetchRadarIndex();
    // a device clock that is minutes off would shift the whole timeline; trust RainViewer's
    const skew = index.generatedMs - Date.now();
    state.clockOffset = Math.abs(skew) > 5 * 60_000 ? skew : 0;
    const changed = state.index?.frames.at(-1)?.time !== index.frames.at(-1)?.time || state.index?.host !== index.host;
    state.index = index;
    state.radarError = false;
    if (changed) syncRadar();
  } catch (err) {
    console.warn(err);
    state.radarError = true;
  }
  renderStatus();
  indexTimer = setTimeout(refreshIndex, state.radarError ? 30_000 : 60_000);
}

let pointTimer: ReturnType<typeof setTimeout> | undefined;
let pointRequest: AbortController | null = null;
async function refreshPoint() {
  clearTimeout(pointTimer);
  pointRequest?.abort();
  const home = state.home;
  if (!home || (document.hidden && (state.met || state.model))) return;
  const request = (pointRequest = new AbortController());
  let next = 10 * 60_000;
  try {
    if (inMetDomain(home)) {
      state.met = await fetchMetNowcast(home, request.signal);
      // MET asks clients not to come back before Expires; add jitter so clients spread out
      if (state.met) next = Math.min(10 * 60_000, Math.max(60_000, state.met.expiresMs - Date.now() + Math.random() * 30_000));
    }
    if (state.met?.radarCoverage !== 'ok') state.model = await fetchModelForecast(home, request.signal);
  } catch (err) {
    if (request.signal.aborted) return;
    console.warn(err);
    next = 2 * 60_000;
  }
  render();
  pointTimer = setTimeout(refreshPoint, next);
}

let lastMinute = minuteNow();
setInterval(() => {
  if (minuteNow() !== lastMinute) {
    lastMinute = minuteNow();
    sendQuery();
    render();
    applyTime();
  }
  renderStatus();
}, 10_000);

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return timeline.stop();
  void refreshIndex();
  void refreshPoint();
  sendQuery();
});
addEventListener('online', () => {
  void refreshIndex();
  void refreshPoint();
});
addEventListener('offline', renderStatus);

// --- timeline ----------------------------------------------------------------------------------

const chart = new Chart($<SVGSVGElement>('chart'), (minute) => {
  timeline.stop();
  timeline.set(minute);
});
const timeline = new Timeline($<HTMLInputElement>('scrubber'), $<HTMLButtonElement>('btn-play'), () => applyTime(), {
  play: t.play,
  pause: t.pause,
});

function applyTime() {
  layer.setTime(now() + timeline.minute * 60_000);
  chart.setCursor(timeline.minute);
  renderTimeLabel();
}

function maybeAutoplay() {
  const ready = state.series?.moving && state.frameCount >= Math.min(HISTORY_FRAMES, state.index?.frames.length ?? 0) - 1;
  if (state.autoplayed || !ready || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  state.autoplayed = true;
  timeline.play(true);
}

// --- rendering ---------------------------------------------------------------------------------

function walkWindow(v: Verdict) {
  switch (v.kind) {
    case 'dry':
    case 'drizzle':
      return { start: 0, minutes: state.walk, dry: true };
    case 'wait':
      return { start: v.leaveIn, minutes: state.walk, dry: true };
    case 'wet':
      return { start: v.leaveIn, minutes: state.walk, dry: false };
    default:
      return null;
  }
}

function render() {
  const nowMs = minuteNow();
  const radar = state.series ? alignSeries(state.series, nowMs) : null;
  const met = state.met ? metSeries(state.met, nowMs) : null;
  const model = state.model ? modelSeries(state.model, nowMs) : null;
  const f = (state.forecast = radar || met || model ? mergeForecast(nowMs, radar, met, model) : null);
  const sheet = $('sheet');
  if (!f) {
    $('verdict-title').textContent = t.checking;
    $('verdict-detail').textContent = '';
    sheet.dataset.tone = 'loading';
    chart.setData(null);
    renderMeta();
    return;
  }
  const verdict = decide({
    rate: f.primary.subarray(SERIES_MINUTES),
    near: f.near?.subarray(SERIES_MINUTES),
    snow: f.snow.subarray(SERIES_MINUTES),
    walkMinutes: state.walk,
    threshold: state.threshold,
  });
  const text = t.verdict(verdict, nowMs, state.walk);
  $('verdict-title').textContent = text.title;
  $('verdict-detail').textContent = text.detail;
  sheet.dataset.tone = text.tone;
  chart.setData({
    primary: f.primary,
    secondary: f.source === 'met' ? f.radar : null,
    near: f.near,
    snow: f.snow,
    threshold: state.threshold,
    walk: walkWindow(verdict),
    totalLabel: `${mm(accumulatedMm(f.primary, SERIES_MINUTES, SERIES_MINUTES + 60))} mm`,
  });
  renderMeta();
  renderTimeLabel();
}

function renderMeta() {
  $('source').textContent = state.forecast?.source ? t.source[state.forecast.source] : '';
  const s = state.skill;
  // only score when enough rain fell near you to judge
  const level: Reliability | null = !s || s.observed < 150 ? null : s.csi >= 0.6 ? 'good' : s.csi >= 0.4 ? 'mixed' : 'poor';
  const el = $('reliability');
  el.textContent = level ? t.reliability(level) : '';
  el.dataset.level = level ?? '';
}

function renderTimeLabel() {
  const m = Math.round(timeline.minute);
  const parts = [clock(minuteNow() + m * 60_000), m === 0 ? t.now : m > 0 ? t.inMin(m) : t.minAgo(-m)];
  const f = state.forecast;
  const rate = f?.primary[m + SERIES_MINUTES];
  if (f && rate !== undefined && Number.isFinite(rate)) {
    parts.push(rate < state.threshold ? t.dry : `${num(rate)} ${t.rateUnit}${f.snow[m + SERIES_MINUTES] ? ` ${t.snow}` : ''}`);
  }
  $('time-label').textContent = parts.join(' · ');
}

function renderStatus() {
  const el = $('status');
  const age = Math.max(0, Math.round((now() - state.latestFrame) / 60_000));
  el.textContent = !navigator.onLine ? t.offline
    : state.radarError && !layer.hasFrames ? t.radarError
    : !state.home ? t.locating
    : !state.latestFrame ? t.loading
    : t.radarAge(age);
  el.classList.toggle('stale', !!state.latestFrame && age > 30);
}

function renderWalkChips() {
  document.querySelectorAll<HTMLButtonElement>('[data-walk]').forEach((b) => {
    b.setAttribute('aria-pressed', String(Number(b.dataset.walk) === state.walk));
  });
}

// --- static UI ---------------------------------------------------------------------------------

document.documentElement.lang = lang;
$('walk-label').textContent = t.walk;
$('walk-unit').textContent = t.minutes;
$('threshold-label').textContent = t.dryBelow;
$('threshold-unit').textContent = t.rateUnit;
$('tick-now').textContent = t.now;
$('chart').setAttribute('aria-label', t.chartLabel);
$('scrubber').setAttribute('aria-label', t.scrubberLabel);
for (const [id, label] of [['btn-locate', t.location], ['btn-store', t.setStore], ['btn-bus', t.buses]]) {
  $(id).setAttribute('aria-label', label);
  $(id).setAttribute('title', label);
}

$('btn-bus').addEventListener('click', () => setBus(!state.bus));
$('btn-store').addEventListener('click', () => setMode(state.mode === 'store' ? 'idle' : 'store'));
$('hint-action').addEventListener('click', () => {
  if (state.mode === 'store' && state.store) setStore(null);
  setMode('idle');
});
document.querySelectorAll<HTMLButtonElement>('[data-walk]').forEach((b) =>
  b.addEventListener('click', () => {
    state.walk = Number(b.dataset.walk);
    save('walk', state.walk);
    renderWalkChips();
    render();
  }),
);
const thresholdSelect = $<HTMLSelectElement>('threshold');
thresholdSelect.value = String(state.threshold);
thresholdSelect.addEventListener('change', () => {
  state.threshold = Number(thresholdSelect.value);
  save('threshold', state.threshold);
  sendQuery();
  render();
});

// --- start -------------------------------------------------------------------------------------

renderWalkChips();
render();
renderStatus();
if (state.home) setHome(state.home, false);
else locate();
setStore(state.store);
setBus(state.bus);
void refreshIndex();
applyTime();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch((err) => console.warn('service worker:', err));
}
