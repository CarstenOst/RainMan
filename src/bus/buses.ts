import { type Map as MlMap, Marker } from 'maplibre-gl';
import type { LngLat } from '../geo';
import { clock, t } from '../i18n';
import {
  type Arrival, type Call, type Departures, fetchArrivals, fetchDepartures, fetchDirections, fetchNearbyStops, fetchVehicles, type Stop,
  type Vehicle, type VehicleFilter,
} from '../sources/entur';
import { load, save } from '../storage';
import { type Favorite, FavoriteForm, type FavoriteFormElements, loadFavorites, saveFavorites } from './favorites';
import { BusLayer } from './layer';
import {
  activePicks, type Bus, busesToShow, delayMinutes, type Destination, destinationsFrom, directTrips, etaByJourney, hasStarted,
  minutesUntil, pickedDepartures, type Trip, unknownDirections, upgradePicks, type Wanted, wantedLines,
} from './model';
import { RouteLayer } from './route';
import { delayLabel, type TripElements, TripView } from './trip';

const VEHICLES_MS = 15_000;
const DEPARTURES_MS = 60_000;
const RETRY_MS = 30_000;
// Below this zoom the map box would hold every bus in the region
const MIN_ZOOM = 10;
// One place often has several stops (Sørlandssenteret vest, terminal, øst): any of them gets you there
const DEST_RADIUS_M = 250;
// With GPS, how many of the nearest stops to try for a direct bus to a favorite
const GPS_CANDIDATES = 4;
const MY_BUSES_MAX = 8;
// Trip directions remembered before starting over; a day in Agder has a few thousand trips
const DIRECTIONS_MAX = 5000;

const isString = (v: unknown): v is string => typeof v === 'string';
const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every(isString);

export interface BusElements {
  sheet: HTMLElement;
  main: HTMLElement;
  title: HTMLElement;
  from: HTMLElement;
  stop: HTMLSelectElement;
  favorites: HTMLElement;
  favoriteForm: FavoriteFormElements;
  favoriteSummary: HTMLElement;
  favoriteSummaryText: HTMLElement;
  favoriteRemove: HTMLButtonElement;
  myBuses: HTMLElement;
  myBusesTitle: HTMLElement;
  myBusList: HTMLUListElement;
  picks: HTMLElement;
  where: HTMLElement;
  hint: HTMLElement;
  list: HTMLUListElement;
  status: HTMLElement;
  credit: HTMLElement;
  trip: TripElements;
}

export interface BusActions {
  now: () => number;
  /** Get a GPS fix if the browser already allows it, without asking; home moves there if one comes. */
  tryGps: () => void;
}

/** Where a favorite starts: the nearest stop with a direct bus (GPS), its saved stop, or one you chose. */
type FromSource = 'gps' | 'saved' | 'chosen';

/**
 * Live buses around you. The panel lists every line from your bus stop, each way; picking
 * some, or a favorite place to go, narrows the map to the buses that will take you there. Tapping
 * a bus shows its trip: every stop with the timetabled time and how late it is.
 */
export class Buses {
  private enabled = false;
  private home: LngLat | null = null;
  /** Home is a GPS fix from this visit, not a stored, searched or picked spot. */
  private viaGps = false;
  /** Bus stops within 1 km of home, nearest first; null until loaded. */
  private stops: Stop[] | null = null;
  /** The stop you chose; the nearest when it isn't near home. */
  private chosenStop = load('busStop', isString);
  private readonly picked = new Set(load('busDest', isStringArray) ?? []);
  private favorites = loadFavorites();
  private activeFavorite = load('busFavorite', isString);
  /** The active favorite's stop and its neighbours. */
  private destGroup: { favoriteId: string; stopIds: string[] } | null = null;
  private favoriteFrom: { stop: Stop; source: FromSource } | null = null;
  private arrivals: Arrival[] = [];
  private trips: Trip[] = [];
  private departures: Departures | null = null;
  private destinations: Destination[] = [];
  private vehicles: Vehicle[] | null = null;
  private vehiclesFor = '';
  /** Which way each trip runs ('outbound', 'inbound'), by trip id: from departures, or looked up. */
  private readonly directions = new Map<string, string>();
  private matched = 0;
  private error = false;
  private readonly requests = { stops: null as AbortController | null, departures: null as AbortController | null, vehicles: null as AbortController | null };
  private readonly timers = { departures: 0, vehicles: 0, move: 0 };
  private readonly rows = new Map<string, { button: HTMLButtonElement; next: HTMLElement }>();
  private myBusesKey = '';
  private readonly layer: BusLayer;
  private readonly trip: TripView;
  private readonly form: FavoriteForm;
  private readonly stopMarker: Marker;
  private readonly destMarker: Marker;

  constructor(
    private readonly map: MlMap,
    private readonly el: BusElements,
    private readonly actions: BusActions,
  ) {
    if (!this.favorite()) this.activeFavorite = null;
    const route = new RouteLayer(map); // first, so the route is drawn under the buses
    this.layer = new BusLayer(map, (bus) => this.openTrip(bus.vehicle.journeyId!, bus.vehicle));
    this.trip = new TripView(map, el.trip, route, actions.now, () => this.closeTrip());
    this.form = new FavoriteForm(el.favoriteForm, () => this.currentStop(), () => this.home, (f) => this.addFavorite(f), () => this.renderFavorites());
    this.stopMarker = new Marker({ element: markerElement('marker-stop') });
    this.destMarker = new Marker({ element: markerElement('marker-dest'), anchor: 'bottom' });

    el.title.textContent = t.busTitle;
    el.from.textContent = t.busFrom;
    el.where.textContent = t.busWhere;
    el.credit.textContent = t.busCredit;
    el.myBusesTitle.textContent = t.yourBuses;
    el.favoriteRemove.textContent = t.favRemove;
    el.favoriteRemove.addEventListener('click', () => this.removeFavorite());
    el.stop.addEventListener('change', () => this.chooseStop(el.stop.value));
    map.on('moveend', () => {
      clearTimeout(this.timers.move);
      if (this.enabled && this.query()?.bounds) this.timers.move = window.setTimeout(() => this.refreshVehicles(), 400);
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !this.enabled) return;
      void this.refreshDepartures();
      void this.refreshVehicles();
    });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && this.trip.journeyId) this.closeTrip();
    });
    this.renderFavorites();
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
      if (this.favorite() && !this.viaGps) this.actions.tryGps();
      return;
    }
    for (const r of Object.values(this.requests)) r?.abort();
    for (const id of Object.values(this.timers)) clearTimeout(id);
    this.vehicles = null;
    this.vehiclesFor = '';
    this.closeTrip(false);
    this.form.close();
    this.layer.clear();
    this.stopMarker.remove();
    this.destMarker.remove();
  }

  setHome(p: LngLat, viaGps: boolean) {
    this.home = p;
    this.viaGps = viaGps;
    this.stops = null;
    this.favoriteFrom = null;
    if (this.enabled) void this.loadStops();
  }

  // --- where from --------------------------------------------------------------------------------

  private favorite(): Favorite | null {
    return this.favorites.find((f) => f.id === this.activeFavorite) ?? null;
  }

  private currentStop(): Stop | null {
    if (this.favorite()) return this.favoriteFrom?.stop ?? null;
    return this.stops?.find((s) => s.id === this.chosenStop) ?? this.stops?.[0] ?? null;
  }

  /** The stops you can start from: the ones near you, plus a favorite's saved stop. */
  private stopOptions(): Stop[] {
    const options = [...(this.stops ?? [])];
    const from = this.favoriteFrom?.stop ?? this.favorite()?.from;
    if (this.favorite() && from && !options.some((s) => s.id === from.id)) options.push({ ...from, distance: NaN });
    return options;
  }

  private chooseStop(id: string) {
    const stop = this.stopOptions().find((s) => s.id === id);
    if (this.favorite()) {
      if (stop) this.favoriteFrom = { stop, source: 'chosen' };
    } else {
      this.chosenStop = id;
      save('busStop', id);
    }
    this.form.renderNote();
    void this.refreshDepartures();
  }

  private async loadStops() {
    this.requests.stops?.abort();
    const home = this.home;
    if (!home) return void this.refreshDepartures();
    const request = (this.requests.stops = new AbortController());
    this.renderStops();
    try {
      this.stops = await fetchNearbyStops(home, 1000, request.signal);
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
    this.form.renderNote();
    void this.refreshDepartures();
  }

  // --- data --------------------------------------------------------------------------------------

  private async refreshDepartures() {
    clearTimeout(this.timers.departures);
    this.requests.departures?.abort();
    if (!this.enabled || (document.hidden && this.departures)) return;
    const request = (this.requests.departures = new AbortController());
    const favorite = this.favorite();
    let next = DEPARTURES_MS;
    try {
      if (favorite) await this.loadFavorite(favorite, request.signal);
      else await this.loadStop(request.signal);
      this.error = false;
    } catch (err) {
      if (request.signal.aborted) return;
      console.warn(err);
      this.error = true;
      this.renderStatus();
      next = RETRY_MS;
    }
    this.timers.departures = window.setTimeout(() => this.refreshDepartures(), next);
  }

  private async loadStop(signal: AbortSignal) {
    const stop = this.currentStop();
    this.showMarker(this.stopMarker, stop, stop?.name);
    if (!stop) {
      this.departures = null;
      return this.setDestinations([]);
    }
    if (this.departures?.stopId !== stop.id) this.setDestinations([]);
    this.departures = await fetchDepartures(stop.id, signal);
    this.learnDirections(this.departures);
    this.setDestinations(destinationsFrom(this.departures));
  }

  private async loadFavorite(favorite: Favorite, signal: AbortSignal) {
    this.showMarker(this.destMarker, favorite, favorite.name);
    if (this.destGroup?.favoriteId !== favorite.id) {
      const near = await fetchNearbyStops(favorite, DEST_RADIUS_M, signal);
      this.destGroup = { favoriteId: favorite.id, stopIds: [...new Set([favorite.id, ...near.map((s) => s.id)])] };
    }
    this.arrivals = await fetchArrivals(this.destGroup.stopIds, signal);
    let departures: Departures | null = null;
    if (!this.favoriteFrom) {
      const found = await this.findStart(favorite, signal);
      this.favoriteFrom = { stop: found.stop, source: found.source };
      departures = found.departures;
      this.renderStops();
      this.form.renderNote();
    }
    const stop = this.favoriteFrom.stop;
    this.showMarker(this.stopMarker, stop, stop.name);
    this.departures = departures ?? (await fetchDepartures(stop.id, signal));
    this.learnDirections(this.departures);
    this.trips = directTrips(this.departures.soon, this.arrivals);
    this.setDestinations(destinationsFrom(this.departures));
  }

  /** With GPS, the nearest stop that has a direct bus there; without, the stop saved with the favorite. */
  private async findStart(favorite: Favorite, signal: AbortSignal): Promise<{ stop: Stop; source: FromSource; departures: Departures | null }> {
    if (this.viaGps && this.home) {
      this.stops ??= await fetchNearbyStops(this.home, 1000, signal);
      const there = new Set(this.destGroup?.stopIds);
      for (const stop of this.stops.filter((s) => !there.has(s.id)).slice(0, GPS_CANDIDATES)) {
        const departures = await fetchDepartures(stop.id, signal);
        if (directTrips(departures.soon, this.arrivals).length) return { stop, source: 'gps', departures };
      }
      if (this.stops[0]) return { stop: this.stops[0], source: 'gps', departures: null };
    }
    return { stop: { ...favorite.from, distance: NaN }, source: 'saved', departures: null };
  }

  private learnDirections(departures: Departures) {
    if (this.directions.size > DIRECTIONS_MAX) this.directions.clear();
    for (const c of [...departures.destinations, ...departures.soon]) this.directions.set(c.journeyId, c.direction);
  }

  /** What you filter for: a favorite's direct buses, or your picks, with their lines one way; null for all. */
  private wanted(): Wanted | null {
    if (this.favorite()) {
      const calls = this.trips.map((trip) => trip.call);
      return { lines: wantedLines(calls), calls };
    }
    const picks = activePicks(this.picked, this.destinations);
    if (!picks.length) return null;
    // the picks' lines, so their buses show even when none leaves your stop soon
    return { lines: wantedLines(picks), calls: pickedDepartures(this.departures?.soon ?? [], picks) };
  }

  /** What to ask for: the lines you want, or every bus in view; plus the trip on show. */
  private query(): VehicleFilter | null {
    const journeyIds = this.trip.journeyId ? [this.trip.journeyId] : [];
    const wanted = this.wanted();
    if (wanted) return { lineIds: [...new Set(wanted.lines.map((l) => l.lineId))], journeyIds };
    if (this.map.getZoom() < MIN_ZOOM) return journeyIds.length ? { journeyIds } : null;
    const b = this.map.getBounds();
    // a margin so buses just outside the view are already there when you pan
    const padX = (b.getEast() - b.getWest()) * 0.2;
    const padY = (b.getNorth() - b.getSouth()) * 0.2;
    return { bounds: [b.getWest() - padX, b.getSouth() - padY, b.getEast() + padX, b.getNorth() + padY], journeyIds };
  }

  private queryKey = (q: VehicleFilter | null) => (q ? JSON.stringify({ ...q, bounds: !!q.bounds }) : '');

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
      const vehicles = await fetchVehicles(query, request.signal);
      await this.lookUpDirections(vehicles, request.signal);
      this.vehicles = vehicles;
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

  /** Which way the buses on your lines are going, for the ones not leaving your stop soon. */
  private async lookUpDirections(vehicles: Vehicle[], signal: AbortSignal) {
    const wanted = this.wanted();
    const missing = wanted ? unknownDirections(vehicles, wanted, this.directions) : [];
    if (!missing.length) return;
    try {
      const found = await fetchDirections(missing, signal);
      // a trip Entur doesn't know stays unknown instead of being asked for every 15 s
      for (const id of missing) this.directions.set(id, found.get(id) ?? '');
    } catch (err) {
      if (signal.aborted) throw err;
      // those buses stay off the map until the next try
      console.warn(err);
    }
  }

  /** Redraw from what we have, and fetch again if the choices now need other buses. */
  private sync() {
    this.update();
    if (this.queryKey(this.query()) !== this.vehiclesFor) void this.refreshVehicles();
  }

  private update() {
    const nowMs = this.actions.now();
    const soon = this.departures?.soon ?? [];
    const wanted = this.wanted();
    const matched = this.enabled ? busesToShow(this.vehicles ?? [], soon, wanted, this.directions) : [];
    // with a filter, count the buses coming to you, not every bus on the line
    this.matched = wanted ? matched.filter((b) => b.mine).length : matched.length;
    const tripId = this.trip.journeyId;
    let shown: Bus[] = matched;
    if (tripId) {
      // only the bus on the trip you're looking at
      const vehicle = this.vehicles?.find((v) => v.journeyId === tripId) ?? null;
      this.trip.setVehicle(vehicle);
      shown = vehicle ? [{ vehicle, mine: true, eta: etaByJourney(soon).get(tripId) ?? null }] : [];
    }
    this.layer.set(shown.map((bus) => ({ bus, label: bus.mine && bus.eta !== null ? t.busEta(minutesUntil(bus.eta, nowMs)) : null })));
    for (const d of this.destinations) {
      const row = this.rows.get(d.key);
      if (row) row.next.textContent = t.busNext(d.next.filter((ms) => ms > nowMs - 60_000).slice(0, 3).map((ms) => minutesUntil(ms, nowMs)));
    }
    this.renderMyBuses(wanted?.calls ?? null, nowMs);
    this.renderFavoriteSummary();
    this.renderHint();
    this.renderStatus();
  }

  // --- favorites ---------------------------------------------------------------------------------

  private activateFavorite(id: string | null) {
    this.activeFavorite = id;
    save('busFavorite', id);
    this.favoriteFrom = this.destGroup = null;
    this.arrivals = [];
    this.trips = [];
    this.closeTrip(false);
    if (!id) this.destMarker.remove();
    this.renderFavorites();
    this.renderStops();
    this.sync();
    void this.refreshDepartures();
    // GPS wins when the browser already allows it; until a fix comes, the saved stop
    if (id && !this.viaGps) this.actions.tryGps();
  }

  private addFavorite(f: Favorite) {
    this.favorites = [...this.favorites.filter((x) => x.id !== f.id), f];
    saveFavorites(this.favorites);
    this.activateFavorite(f.id);
  }

  private removeFavorite() {
    this.favorites = this.favorites.filter((f) => f.id !== this.activeFavorite);
    saveFavorites(this.favorites);
    this.activateFavorite(null);
  }

  private renderFavorites() {
    const chips = this.favorites.map((f) => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'fav-chip';
      chip.textContent = f.name;
      chip.setAttribute('aria-pressed', String(f.id === this.activeFavorite));
      chip.addEventListener('click', () => this.activateFavorite(f.id === this.activeFavorite ? null : f.id));
      return chip;
    });
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'fav-chip add';
    add.textContent = `+ ${t.addFavorite}`;
    add.title = t.addFavoriteLabel;
    add.setAttribute('aria-expanded', String(this.form.isOpen));
    add.addEventListener('click', () => {
      if (this.form.isOpen) return this.form.close();
      this.form.open();
      add.setAttribute('aria-expanded', 'true');
    });
    this.el.favorites.replaceChildren(...chips, add);
    this.el.picks.hidden = !!this.favorite();
  }

  private renderFavoriteSummary() {
    const from = this.favoriteFrom;
    this.el.favoriteSummary.hidden = !this.favorite();
    this.el.favoriteSummaryText.textContent = !from ? ''
      : from.source === 'gps' ? t.favFromGps(from.stop.name)
      : from.source === 'saved' ? t.favFromSaved(from.stop.name)
      : t.favFromChosen(from.stop.name);
  }

  // --- trip --------------------------------------------------------------------------------------

  private openTrip(journeyId: string, vehicle: Vehicle | null, call?: Call) {
    this.form.close();
    this.el.main.hidden = true;
    vehicle ??= this.vehicles?.find((v) => v.journeyId === journeyId) ?? null;
    this.trip.open(
      journeyId,
      { fromStopId: this.currentStop()?.id ?? null, destStopIds: new Set(this.destGroup?.stopIds ?? []) },
      vehicle,
      { publicCode: vehicle?.publicCode ?? call?.publicCode ?? '', destination: vehicle?.destination || call?.destination || '' },
    );
    this.sync();
  }

  private closeTrip(redraw = true) {
    if (!this.trip.journeyId) return;
    this.trip.close();
    this.el.main.hidden = false;
    if (redraw) this.sync();
  }

  // --- panel -------------------------------------------------------------------------------------

  private renderStops() {
    const select = this.el.stop;
    select.replaceChildren();
    const option = (value: string, text: string) => select.append(new Option(text, value));
    const options = this.stopOptions();
    if (!options.length) option('', this.stops ? t.busNoStops : t.busFindingStops);
    for (const s of options) option(s.id, Number.isFinite(s.distance) ? `${s.name} · ${Math.round(s.distance)} m` : t.savedStop(s.name));
    select.disabled = !options.length;
    select.value = this.currentStop()?.id ?? '';
  }

  private showMarker(marker: Marker, at: LngLat | null, title?: string) {
    if (!at || !this.enabled) return void marker.remove();
    marker.setLngLat([at.lng, at.lat]).addTo(this.map);
    marker.getElement().title = title ?? '';
  }

  private setDestinations(destinations: Destination[]) {
    const rows = (list: Destination[]) => list.map((d) => `${d.key}=${d.destination}`).join('\n');
    let changed = rows(destinations) !== rows(this.destinations);
    this.destinations = destinations;
    const upgraded = upgradePicks(this.picked, destinations);
    if (upgraded.size !== this.picked.size || [...upgraded].some((key) => !this.picked.has(key))) {
      this.picked.clear();
      for (const key of upgraded) this.picked.add(key);
      save('busDest', [...this.picked]);
      changed = true;
    }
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
      const name = span('dest-name', d.destination);
      // every sign this way, the longer forms the label leaves out included
      if (d.signs.length > 1) name.title = d.signs.join(' · ');
      if (d.quay) {
        const quay = span('quay', d.quay);
        quay.title = t.platform(d.quay);
        name.append(' ', quay);
      }
      const next = span('dest-next', '');
      button.append(span('line-badge', d.publicCode), name, next);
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
    this.sync();
  }

  /** Your departures, soonest first: when, how late, whether the bus is on the road. */
  private renderMyBuses(wanted: Call[] | null, nowMs: number) {
    this.el.myBuses.hidden = wanted === null;
    if (!wanted) return void (this.myBusesKey = '');
    // a bus assigned to the trip but not yet driving it isn't on its way to you
    const live = new Set(this.vehicles?.filter(hasStarted).map((v) => v.journeyId));
    const arrivals = new Map(this.trips.map((trip) => [trip.call.journeyId, trip.arrival]));
    const rows = wanted
      .filter((c) => c.expected > nowMs - 60_000)
      .slice(0, MY_BUSES_MAX)
      .map((call) => {
        const arrival = arrivals.get(call.journeyId);
        return {
          call,
          live: live.has(call.journeyId),
          eta: t.busEta(minutesUntil(call.expected, nowMs)),
          planned: clock(call.aimed),
          delay: delayMinutes(call.aimed, call.expected),
          arrives: arrival ? t.arrives(clock(arrival.expected)) : '',
        };
      });
    const key = JSON.stringify(rows.map((r) => [r.call.journeyId, r.live, r.eta, r.delay, r.arrives]));
    if (key === this.myBusesKey) return;
    this.myBusesKey = key;
    const items = rows.map((r) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'my-bus';
      const delay = span(`delay${r.delay >= 3 ? ' late' : r.delay > 0 ? ' behind' : r.delay < 0 ? ' early' : ''}`, delayLabel(r.delay));
      const sub = span('my-bus-sub', '');
      sub.append(r.planned, ' ', delay);
      if (r.arrives) sub.append(` · ${r.arrives}`);
      const main = span('my-bus-main', '');
      main.append(span('my-bus-dest', r.call.destination), sub);
      const eta = span('my-bus-eta', r.eta);
      if (r.live) {
        const dot = span('live-dot', '');
        dot.title = t.live;
        eta.prepend(dot);
      }
      button.append(span('line-badge', r.call.publicCode), main, eta);
      button.addEventListener('click', () => this.openTrip(r.call.journeyId, null, r.call));
      const li = document.createElement('li');
      li.append(button);
      return li;
    });
    if (!items.length) {
      const favorite = this.favorite();
      const li = document.createElement('li');
      li.className = 'empty';
      li.textContent = favorite ? t.favNoDirect(favorite.name) : t.noPickedDepartures;
      // still loading is not the same as none
      if (!favorite || this.favoriteFrom) items.push(li);
    }
    this.el.myBusList.replaceChildren(...items);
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
    this.el.status.textContent = this.error ? t.busError
      : this.vehicles === null ? t.busLoading
      : !query ? t.busZoomIn
      : this.wanted() ? t.busMine(this.matched)
      : t.busAll(this.matched);
    this.el.status.dataset.error = String(this.error);
  }
}

function markerElement(className: string) {
  const el = document.createElement('div');
  el.className = className;
  return el;
}

function span(className: string, text: string) {
  const el = document.createElement('span');
  el.className = className;
  el.textContent = text;
  return el;
}
