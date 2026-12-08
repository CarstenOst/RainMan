import type { Feature, FeatureCollection } from 'geojson';
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl';

const LINE = 'rainman-route';
const STOPS = 'rainman-route-stops';
const ACCENT = '#2563eb';
const PASSED = '#94a3b8';
const BELOW = 'rainman-bus-labels'; // buses stay on top of the route

export interface RouteStop {
  lng: number;
  lat: number;
  name: string;
  /** "16:45 +2": the timetable and how late the bus is. */
  time: string;
  passed: boolean;
  /** Your stop or the stop you're going to: drawn larger and labelled first. */
  key: boolean;
}

const empty = (): FeatureCollection => ({ type: 'FeatureCollection', features: [] });

/** A trip on the map: the road it drives and its stops with times. */
export class RouteLayer {
  private line: FeatureCollection = empty();
  private stops: FeatureCollection = empty();

  constructor(private readonly map: MlMap) {
    map.on('style.load', () => this.install());
  }

  private install() {
    const map = this.map;
    if (map.getSource(LINE)) return;
    const dark = matchMedia('(prefers-color-scheme: dark)').matches;
    const before = map.getLayer(BELOW) ? BELOW : undefined;
    map.addSource(LINE, { type: 'geojson', data: this.line });
    map.addSource(STOPS, { type: 'geojson', data: this.stops });
    map.addLayer({
      id: `${LINE}-casing`, type: 'line', source: LINE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': dark ? '#0b1220' : '#ffffff', 'line-width': 8, 'line-opacity': 0.9 },
    }, before);
    map.addLayer({
      id: LINE, type: 'line', source: LINE,
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': ACCENT, 'line-width': 4 },
    }, before);
    map.addLayer({
      id: `${STOPS}-dots`, type: 'circle', source: STOPS,
      paint: {
        'circle-radius': ['case', ['get', 'key'], 7, 4.5],
        'circle-color': ['case', ['get', 'passed'], PASSED, '#ffffff'],
        'circle-stroke-color': ['case', ['get', 'passed'], '#ffffff', ACCENT],
        'circle-stroke-width': ['case', ['get', 'key'], 3, 2],
      },
    }, before);
    map.addLayer({
      id: `${STOPS}-labels`, type: 'symbol', source: STOPS,
      layout: {
        'text-field': ['format', ['get', 'name'], {}, '\n', {}, ['get', 'time'], { 'text-font': ['literal', ['Noto Sans Bold']] }],
        'text-font': ['Noto Sans Regular'],
        'text-size': 11,
        'text-anchor': 'left',
        'text-justify': 'left',
        'text-offset': [0.9, 0],
        'text-max-width': 12,
        // labels that would collide are left out; your stops win
        'symbol-sort-key': ['case', ['get', 'key'], 0, ['get', 'passed'], 2, 1],
      },
      paint: {
        'text-color': ['case', ['get', 'passed'], dark ? '#94a3b8' : '#64748b', dark ? '#e5edf8' : '#0f172a'],
        'text-halo-color': dark ? '#0b1220' : '#ffffff',
        'text-halo-width': 1.5,
      },
    }, before);
  }

  show(shape: [number, number][], stops: RouteStop[]) {
    const coordinates = shape.length > 1 ? shape : stops.map((s): [number, number] => [s.lng, s.lat]);
    this.line = { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates } }] };
    this.stops = {
      type: 'FeatureCollection',
      features: stops.map((s): Feature => ({
        type: 'Feature',
        properties: { name: s.name, time: s.time, passed: s.passed, key: s.key },
        geometry: { type: 'Point', coordinates: [s.lng, s.lat] },
      })),
    };
    this.sync();
  }

  clear() {
    this.line = empty();
    this.stops = empty();
    this.sync();
  }

  private sync() {
    (this.map.getSource(LINE) as GeoJSONSource | undefined)?.setData(this.line);
    (this.map.getSource(STOPS) as GeoJSONSource | undefined)?.setData(this.stops);
  }
}
