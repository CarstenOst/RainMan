import { type Map as MlMap, Marker, Popup } from 'maplibre-gl';
import type { LngLat } from '../geo';
import { clock, t } from '../i18n';
import {
  type Bounds, type Departures, fetchDepartures, fetchNearbyStops, fetchVehiclesIn, fetchVehiclesOnLines, type Stop, type Vehicle,
} from '../sources/entur';
import { load, save } from '../storage';
import { BusLayer } from './layer';
import { activePicks, type Bus, busesToShow, type Destination, destinationsFrom, minutesUntil } from './model';

const VEHICLES_MS = 15_000;
const DEPARTURES_MS = 60_000;
const RETRY_MS = 30_000;
// Below this zoom the map box would hold every bus in the region
const MIN_ZOOM = 10;

const isString = (v: unknown): v is string => typeof v === 'string';
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString);

export interface BusElements {
  sheet: HTMLElement;
  title: HTMLElement;
  from: HTMLElement;
  stop: HTMLSelectElement;
  where: HTMLElement;
  hint: HTMLElement;
  list: HTMLUListElement;
  status: HTMLElement;
  credit: HTMLElement;
}

type VehicleQuery = { kind: 'lines'; lineIds: string[] } | { kind: 'box'; bounds: Bounds };

/**
 * Live buses around you. The panel lists every line and destination from your bus stop;
 * picking some narrows the map to the buses that will stop there on the way.
 */
export class Buses {
  private enabled = false;
  private home: LngLat | null = null;
  /** Bus stops within 1 km of home, nearest first; null until loaded. */
  private stops: Stop[] | null = null;
  /** The stop you chose; the nearest when it isn't near home. */
  private chosenStop = load('busStop', isString);
  private readonly picked = new Set(load('busDest', isStringArray) ?? []);
  private departures: Departures | null = null;
  private destinations: Destination[] = [];
  private vehicles: Vehicle[] | null = null;
  private vehiclesFor = '';
  private shown: Bus[] = [];
  private error = false;
  private readonly requests = { stops: null as AbortController | null, departures: null as AbortController | null, vehicles: null as AbortController | null };
  private readonly timers = { departures: 0, vehicles: 0, move: 0 };
  private readonly rows = new Map<string, { button: HTMLButtonElement; next: HTMLElement }>();
  private readonly layer: BusLayer;
  private readonly stopMarker: Marker;
  private popup: { bus: string; popup: Popup } | null = null;

  constructor(
    private readonly map: MlMap,
    private readonly el: BusElements,
    private readonly now: () => number,
  ) {
    this.layer = new BusLayer(map, (bus) => this.openPopup(bus));
    const pin = document.createElement('div');
    pin.className = 'marker-stop';
    this.stopMarker = new Marker({ element: pin });
    el.title.textContent = t.busTitle;
    el.from.textContent = t.busFrom;
    el.where.textContent = t.busWhere;
    el.credit.textContent = t.busCredit;
    el.stop.addEventListener('change', () => this.chooseStop(el.stop.value));
    map.on('moveend', () => {
      clearTimeout(this.timers.move);
      if (this.enabled && this.query()?.kind === 'box') this.timers.move = window.setTimeout(() => this.refreshVehicles(), 400);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !this.enabled) return;
      if (this.stops) void this.refreshDepartures();
      void this.refreshVehicles();
    });
    this.renderStops();
    this.renderStatus();
  }

  get on() {
    return this.enabled;
  }

  setEnabled(on: boolean) {
    if (on === this.enabled) return;
    this.enabled = on;
    this.el.sheet.hidden = !on;
    if (on) {
      if (this.stops) void this.refreshDepartures();
      else void this.loadStops();
      void this.refreshVehicles();
      return;
    }
    for (const r of Object.values(this.requests)) r?.abort();
    for (const id of Object.values(this.timers)) clearTimeout(id);
    this.vehicles = null;
    this.vehiclesFor = '';
    this.layer.clear();
    this.stopMarker.remove();
    this.closePopup();
  }

  setHome(p: LngLat) {
    this.home = p;
    this.stops = null;
    if (this.enabled) void this.loadStops();
  }

  // --- data ------------------------------------------------------------------------------------

  private currentStop(): Stop | null {
    return this.stops?.find((s) => s.id === this.chosenStop) ?? this.stops?.[0] ?? null;
  }

  private async loadStops() {
    this.requests.stops?.abort();
    const home = this.home;
    if (!home) return;
    const request = (this.requests.stops = new AbortController());
    this.renderStops();
    try {
      this.stops = await fetchNearbyStops(home, request.signal);
      this.error = false;
    } catch (err) {
      if (request.signal.aborted) return;
      console.warn(err);
      this.error = true;
      this.renderStatus();
      this.timers.departures = window.setTimeout(() => this.enabled && this.loadStops(), RETRY_MS);
      return;
    }
    this.renderStops();
    this.departures = null;
    void this.refreshDepartures();
  }

  private chooseStop(id: string) {
    this.chosenStop = id;
    save('busStop', id);
    this.departures = null;
    void this.refreshDepartures();
  }

  private async refreshDepartures() {
    clearTimeout(this.timers.departures);
    this.requests.departures?.abort();
    if (!this.enabled || (document.hidden && this.departures)) return;
    const stop = this.currentStop();
    this.showStop(stop);
    if (!stop) {
      this.departures = null;
      this.setDestinations([]);
      return;
    }
    if (this.departures?.stopId !== stop.id) this.setDestinations([]);
    const request = (this.requests.departures = new AbortController());
    let next = DEPARTURES_MS;
    try {
      this.departures = await fetchDepartures(stop.id, request.signal);
      this.error = false;
      this.setDestinations(destinationsFrom(this.departures));
    } catch (err) {
      if (request.signal.aborted) return;
      console.warn(err);
      this.error = true;
      this.renderStatus();
      next = RETRY_MS;
    }
    this.timers.departures = window.setTimeout(() => this.refreshDepartures(), next);
  }

  /** What to ask for: the picked lines, or every bus in view. */
  private query(): VehicleQuery | null {
    const picks = activePicks(this.picked, this.destinations);
    if (picks.length) return { kind: 'lines', lineIds: [...new Set(picks.map((p) => p.lineId))].sort() };
    if (this.map.getZoom() < MIN_ZOOM) return null;
    const b = this.map.getBounds();
    // a margin so buses just outside the view are already there when you pan
    const padX = (b.getEast() - b.getWest()) * 0.2;
    const padY = (b.getNorth() - b.getSouth()) * 0.2;
    return { kind: 'box', bounds: [b.getWest() - padX, b.getSouth() - padY, b.getEast() + padX, b.getNorth() + padY] };
  }

  private queryKey = (q: VehicleQuery | null) => (q?.kind === 'lines' ? `lines:${q.lineIds.join(',')}` : q ? 'box' : '');

  private async refreshVehicles() {
    clearTimeout(this.timers.vehicles);
    this.requests.vehicles?.abort();
    if (!this.enabled || (document.hidden && this.vehicles)) return;
    const query = this.query();
    if (!query) {
      this.vehicles = [];
      this.vehiclesFor = '';
      return this.update();
    }
    const request = (this.requests.vehicles = new AbortController());
    let next = VEHICLES_MS;
    try {
      this.vehicles = query.kind === 'lines'
        ? await fetchVehiclesOnLines(query.lineIds, request.signal)
        : await fetchVehiclesIn(query.bounds, request.signal);
      this.vehiclesFor = this.queryKey(query);
      this.error = false;
    } catch (err) {
      if (request.signal.aborted) return;
      console.warn(err);
      this.error = true;
      next = RETRY_MS;
    }
    this.update();
    this.timers.vehicles = window.setTimeout(() => this.refreshVehicles(), next);
  }

  /** Redraw from what we have, and fetch again if the picks now need other buses. */
  private sync() {
    this.update();
    if (this.queryKey(this.query()) !== this.vehiclesFor) void this.refreshVehicles();
  }

  private update() {
    const picks = activePicks(this.picked, this.destinations);
    this.shown = this.enabled ? busesToShow(this.vehicles ?? [], this.departures?.soon ?? [], picks) : [];
    const nowMs = this.now();
    this.layer.set(this.shown.map((bus) => ({ bus, label: bus.mine && bus.eta !== null ? t.busEta(minutesUntil(bus.eta, nowMs)) : null })));
    for (const d of this.destinations) {
      const row = this.rows.get(d.key);
      if (row) row.next.textContent = t.busNext(d.next.filter((ms) => ms > nowMs - 60_000).slice(0, 3).map((ms) => minutesUntil(ms, nowMs)));
    }
    const popupBus = this.popup && this.shown.find((b) => b.vehicle.id === this.popup!.bus);
    if (popupBus) this.popup!.popup.setLngLat([popupBus.vehicle.lng, popupBus.vehicle.lat]);
    this.renderHint();
    this.renderStatus();
  }

  // --- panel -----------------------------------------------------------------------------------

  private renderStops() {
    const select = this.el.stop;
    select.replaceChildren();
    const option = (value: string, text: string) => select.append(new Option(text, value));
    if (!this.stops) option('', t.busFindingStops);
    else if (!this.stops.length) option('', t.busNoStops);
    for (const s of this.stops ?? []) option(s.id, `${s.name} · ${Math.round(s.distance)} m`);
    select.disabled = !this.stops?.length;
    select.value = this.currentStop()?.id ?? '';
  }

  private showStop(stop: Stop | null) {
    if (stop && this.enabled) {
      this.stopMarker.setLngLat([stop.lng, stop.lat]).addTo(this.map);
      this.stopMarker.getElement().title = stop.name;
    } else {
      this.stopMarker.remove();
    }
  }

  private setDestinations(destinations: Destination[]) {
    const changed = destinations.map((d) => d.key).join('\n') !== this.destinations.map((d) => d.key).join('\n');
    this.destinations = destinations;
    if (changed) this.renderList();
    this.sync();
  }

  private renderList() {
    this.rows.clear();
    const items = this.destinations.map((d) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'dest';
      button.setAttribute('aria-pressed', String(this.picked.has(d.key)));
      const line = document.createElement('span');
      line.className = 'line-badge';
      line.textContent = d.publicCode;
      const name = document.createElement('span');
      name.className = 'dest-name';
      name.textContent = d.destination;
      if (d.quay) {
        const quay = document.createElement('span');
        quay.className = 'quay';
        quay.textContent = d.quay;
        quay.title = t.platform(d.quay);
        name.append(' ', quay);
      }
      const next = document.createElement('span');
      next.className = 'dest-next';
      button.append(line, name, next);
      button.addEventListener('click', () => this.toggle(d.key, button));
      this.rows.set(d.key, { button, next });
      const li = document.createElement('li');
      li.append(button);
      return li;
    });
    this.el.list.replaceChildren(...items);
  }

  private toggle(key: string, button: HTMLButtonElement) {
    if (this.picked.has(key)) this.picked.delete(key);
    else this.picked.add(key);
    button.setAttribute('aria-pressed', String(this.picked.has(key)));
    save('busDest', [...this.picked]);
    this.closePopup();
    this.sync();
  }

  private renderHint() {
    const loaded = this.departures !== null && this.departures.stopId === this.currentStop()?.id;
    this.el.hint.textContent = !this.currentStop() ? ''
      : loaded && !this.destinations.length ? t.busNoDepartures
      : activePicks(this.picked, this.destinations).length ? t.busFiltered
      : this.destinations.length ? t.busPickHint
      : '';
  }

  private renderStatus() {
    const query = this.query();
    const mine = query?.kind === 'lines';
    this.el.status.textContent = this.error ? t.busError
      : this.vehicles === null ? t.busLoading
      : !query ? t.busZoomIn
      : mine ? t.busMine(this.shown.length)
      : t.busAll(this.shown.length);
    this.el.status.dataset.error = String(this.error);
  }

  // --- popup -----------------------------------------------------------------------------------

  private openPopup(bus: Bus) {
    this.closePopup();
    const v = bus.vehicle;
    const body = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = `${v.publicCode} → ${v.destination}`;
    const delay = document.createElement('div');
    delay.textContent = t.busDelay(v.delay);
    body.append(title, delay);
    const stop = this.currentStop();
    if (bus.eta !== null && stop) {
      const eta = document.createElement('div');
      eta.textContent = t.busLeaves(stop.name, clock(bus.eta), minutesUntil(bus.eta, this.now()));
      body.append(eta);
    }
    const popup = new Popup({ closeButton: false, offset: 18, className: 'bus-popup', maxWidth: '260px' })
      .setLngLat([v.lng, v.lat])
      .setDOMContent(body)
      .addTo(this.map);
    popup.on('close', () => {
      if (this.popup?.popup === popup) this.popup = null;
    });
    this.popup = { bus: v.id, popup };
  }

  private closePopup() {
    this.popup?.popup.remove();
    this.popup = null;
  }
}
