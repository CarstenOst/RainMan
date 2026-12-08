import type { Feature, FeatureCollection } from 'geojson';
import type { GeoJSONSource, Map as MlMap, MapLayerMouseEvent } from 'maplibre-gl';
import { type Bus, hasStarted } from './model';

const SOURCE = 'rainman-buses';
const ICONS = 'rainman-bus-icons';
const LABELS = 'rainman-bus-labels';
const MINE = '#2563eb';
const OTHER = '#475569';
const GLIDE_MS = 1200;
const NO_GLIDE_KM = 1.5; // a jump this long is a bus starting a new trip, not driving

export interface BusItem {
  bus: Bus;
  /** Text under the bus, e.g. "4 min" to your stop. */
  label: string | null;
}

interface Shown {
  item: BusItem;
  from: [number, number];
  to: [number, number];
}

/** A bus marker: a disc, and a pointer for the heading when the bus reports one (north up). */
function busIcon(fill: string, pointer: boolean, ratio: number): ImageData {
  const size = 42;
  const c = 21;
  const r = 13;
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = size * ratio;
  const g = canvas.getContext('2d')!;
  g.scale(ratio, ratio);
  g.beginPath();
  if (pointer) {
    const apex = 19; // distance from the centre to the tip
    const a = Math.acos(r / apex);
    g.moveTo(c, c - apex);
    g.arc(c, c, r, -Math.PI / 2 + a, (3 * Math.PI) / 2 - a);
    g.closePath();
  } else {
    g.arc(c, c, r, 0, 2 * Math.PI);
  }
  g.fillStyle = fill;
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = '#ffffff';
  g.stroke();
  return g.getImageData(0, 0, size * ratio, size * ratio);
}

const ease = (k: number) => 1 - (1 - k) ** 3;

export class BusLayer {
  private shown = new Map<string, Shown>();
  private glideStart = 0;
  private frame = 0;

  constructor(
    private readonly map: MlMap,
    private readonly onSelect: (bus: Bus) => void,
  ) {
    map.on('style.load', () => this.install());
    map.on('click', ICONS, (e: MapLayerMouseEvent) => {
      const id = e.features?.[0]?.properties?.id;
      const shown = typeof id === 'string' ? this.shown.get(id) : undefined;
      if (shown) this.onSelect(shown.item.bus);
    });
    map.on('mouseenter', ICONS, () => (map.getCanvas().style.cursor = 'pointer'));
    map.on('mouseleave', ICONS, () => (map.getCanvas().style.cursor = ''));
  }

  /** The style was (re)loaded: images, source and layers are gone and must be added again. */
  private install() {
    const map = this.map;
    if (map.getSource(SOURCE)) return;
    const ratio = Math.min(3, Math.ceil(devicePixelRatio || 1));
    for (const [name, fill] of [['mine', MINE], ['other', OTHER]]) {
      map.addImage(`bus-${name}`, busIcon(fill, false, ratio), { pixelRatio: ratio });
      map.addImage(`bus-${name}-dir`, busIcon(fill, true, ratio), { pixelRatio: ratio });
    }
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    map.addSource(SOURCE, { type: 'geojson', data: this.collection(1) });
    map.addLayer({
      id: LABELS,
      type: 'symbol',
      source: SOURCE,
      filter: ['has', 'label'],
      layout: {
        'text-field': ['get', 'label'],
        'text-font': ['Noto Sans Bold'],
        'text-size': 12,
        'text-anchor': 'top',
        'text-offset': [0, 1.35],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
      },
      paint: {
        'text-color': dark ? '#e5edf8' : '#0f172a',
        'text-halo-color': dark ? '#0b1220' : '#ffffff',
        'text-halo-width': 1.6,
      },
    });
    map.addLayer({
      id: ICONS,
      type: 'symbol',
      source: SOURCE,
      layout: {
        'icon-image': ['concat', 'bus-', ['case', ['get', 'mine'], 'mine', 'other'], ['case', ['has', 'bearing'], '-dir', '']],
        'icon-rotate': ['coalesce', ['get', 'bearing'], 0],
        'icon-rotation-alignment': 'map',
        'icon-allow-overlap': true,
        'icon-ignore-placement': true,
        'text-field': ['get', 'code'],
        'text-font': ['Noto Sans Bold'],
        'text-size': ['case', ['>=', ['length', ['get', 'code']], 4], 9, 11],
        'text-allow-overlap': true,
        'text-ignore-placement': true,
        'symbol-sort-key': ['case', ['get', 'mine'], 1, 0],
      },
      paint: { 'text-color': '#ffffff' },
    });
  }

  /** Show these buses; ones already on the map glide to their new positions. */
  set(items: BusItem[]) {
    const k = this.progress();
    const next = new Map<string, Shown>();
    for (const item of items) {
      const v = item.bus.vehicle;
      const to: [number, number] = [v.lng, v.lat];
      const prev = this.shown.get(v.id);
      const from = prev ? lerp(prev.from, prev.to, k) : to;
      next.set(v.id, { item, from: kmBetween(from, to) > NO_GLIDE_KM ? to : from, to });
    }
    this.shown = next;
    this.glideStart = performance.now();
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  clear() {
    this.set([]);
  }

  private progress() {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return 1;
    return ease(Math.min(1, (performance.now() - this.glideStart) / GLIDE_MS));
  }

  private readonly tick = () => {
    const k = this.progress();
    (this.map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(this.collection(k));
    this.frame = k < 1 ? requestAnimationFrame(this.tick) : 0;
  };

  private collection(k: number): FeatureCollection {
    const features: Feature[] = [];
    for (const [id, s] of this.shown) {
      const v = s.item.bus.vehicle;
      const properties: Record<string, unknown> = { id, code: v.publicCode ?? '', mine: s.item.bus.mine };
      // a bus that hasn't started the trip may be heading anywhere, the other way included
      if (v.bearing !== null && hasStarted(v)) properties.bearing = v.bearing;
      if (s.item.label) properties.label = s.item.label;
      features.push({ type: 'Feature', properties, geometry: { type: 'Point', coordinates: lerp(s.from, s.to, k) } });
    }
    return { type: 'FeatureCollection', features };
  }
}

const lerp = (a: [number, number], b: [number, number], k: number): [number, number] => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k];

function kmBetween(a: [number, number], b: [number, number]) {
  const dx = (b[0] - a[0]) * 111.32 * Math.cos((a[1] * Math.PI) / 180);
  const dy = (b[1] - a[1]) * 110.57;
  return Math.hypot(dx, dy);
}
