import { LngLatBounds, type Map as MlMap } from 'maplibre-gl';
import { clock, t } from '../i18n';
import { fetchJourney, type Journey, type JourneyStop, type Vehicle } from '../sources/entur';
import { delayMinutes, isPassed, nextStopIndex } from './model';
import type { RouteLayer } from './route';

const REFRESH_MS = 30_000;
const RETRY_MS = 15_000;

export interface TripElements {
  root: HTMLElement;
  back: HTMLButtonElement;
  line: HTMLElement;
  destination: HTMLElement;
  summary: HTMLElement;
  stops: HTMLOListElement;
}

export interface TripContext {
  /** Your stop, highlighted. */
  fromStopId: string | null;
  /** The favorite's stops, highlighted. */
  destStopIds: ReadonlySet<string>;
}

/** "+2" late, "−1" early, "" on time. */
export function delayLabel(minutes: number): string {
  return minutes > 0 ? `+${minutes}` : minutes < 0 ? `−${-minutes}` : '';
}

const stopTime = (s: JourneyStop) => `${clock(s.aimed)} ${delayLabel(delayMinutes(s.aimed, s.actual ?? s.expected))}`.trim();

/** One trip: every stop with its timetabled time and how late the bus is there, on the map and in a list. */
export class TripView {
  private id: string | null = null;
  private journey: Journey | null = null;
  private context: TripContext = { fromStopId: null, destStopIds: new Set() };
  private vehicle: Vehicle | null = null;
  private request: AbortController | null = null;
  private timer = 0;
  private fitted = false;

  constructor(
    private readonly map: MlMap,
    private readonly el: TripElements,
    private readonly route: RouteLayer,
    private readonly now: () => number,
    onBack: () => void,
  ) {
    el.back.setAttribute('aria-label', t.tripBack);
    el.back.title = t.tripBack;
    el.back.addEventListener('click', onBack);
    document.addEventListener('visibilitychange', () => {
      if (!document.hidden && this.id) void this.refresh();
    });
  }

  /** The trip on show, if any. */
  get journeyId() {
    return this.id;
  }

  /** `label` fills the header until the trip has loaded. */
  open(journeyId: string, context: TripContext, vehicle: Vehicle | null, label: { publicCode: string; destination: string }) {
    this.close();
    this.id = journeyId;
    this.context = context;
    this.vehicle = vehicle;
    this.fitted = false;
    this.el.root.hidden = false;
    this.el.line.textContent = label.publicCode;
    this.el.destination.textContent = label.destination;
    this.el.summary.textContent = t.tripLoading;
    this.el.stops.replaceChildren();
    void this.refresh();
  }

  close() {
    this.id = this.journey = null;
    this.request?.abort();
    clearTimeout(this.timer);
    this.el.root.hidden = true;
    this.route.clear();
  }

  /** The live bus on this trip moved, or disappeared. */
  setVehicle(vehicle: Vehicle | null) {
    this.vehicle = vehicle;
    if (this.journey) this.renderSummary();
  }

  private async refresh() {
    clearTimeout(this.timer);
    this.request?.abort();
    const id = this.id;
    if (!id || (document.hidden && this.journey)) return;
    const request = (this.request = new AbortController());
    let next = REFRESH_MS;
    try {
      const journey = await fetchJourney(id, request.signal);
      if (!journey) throw new Error(`Entur: no trip ${id}`);
      this.journey = journey;
      this.render();
    } catch (err) {
      if (request.signal.aborted) return;
      console.warn(err);
      if (!this.journey) this.el.summary.textContent = t.tripError;
      next = RETRY_MS;
    }
    this.timer = window.setTimeout(() => this.refresh(), next);
  }

  private render() {
    const j = this.journey!;
    const nowMs = this.now();
    const next = nextStopIndex(j.stops, nowMs);
    this.el.line.textContent = j.publicCode;
    this.el.destination.textContent = j.destination;
    this.renderSummary();

    const role = (s: JourneyStop) =>
      s.stopId === this.context.fromStopId ? 'from' : this.context.destStopIds.has(s.stopId) ? 'dest' : '';
    const scrollTop = this.el.stops.scrollTop;
    const rows = j.stops.map((s, i) => {
      const li = document.createElement('li');
      const r = role(s);
      li.className = [i < next && 'passed', i === next && 'next', r, s.cancelled && 'cancelled'].filter(Boolean).join(' ');
      const delay = delayMinutes(s.aimed, s.actual ?? s.expected);
      li.title = t.plannedExpected(clock(s.aimed), clock(s.actual ?? s.expected));
      const button = document.createElement('button');
      button.type = 'button';
      const time = document.createElement('span');
      time.className = 'stop-time';
      const planned = document.createElement('span');
      planned.textContent = clock(s.aimed);
      const late = document.createElement('span');
      late.className = `delay${delay >= 3 ? ' late' : delay > 0 ? ' behind' : delay < 0 ? ' early' : ''}`;
      late.textContent = delayLabel(delay);
      time.append(planned, late);
      const dot = document.createElement('span');
      dot.className = 'stop-dot';
      const name = document.createElement('span');
      name.className = 'stop-name';
      name.textContent = s.name;
      const tag = r === 'from' ? t.yourStop : r === 'dest' ? t.yourDestination : s.cancelled ? t.cancelled : '';
      if (tag) {
        const span = document.createElement('span');
        span.className = 'tag';
        span.textContent = tag;
        name.append(' ', span);
      }
      button.append(time, dot, name);
      button.addEventListener('click', () => this.map.easeTo({ center: [s.lng, s.lat], zoom: Math.max(this.map.getZoom(), 14) }));
      li.append(button);
      return li;
    });
    this.el.stops.replaceChildren(...rows);

    this.route.show(
      j.shape,
      j.stops.map((s) => ({ lng: s.lng, lat: s.lat, name: s.name, time: stopTime(s), passed: isPassed(s, nowMs), key: role(s) !== '' })),
    );

    if (this.fitted) {
      this.el.stops.scrollTop = scrollTop;
      return;
    }
    this.fitted = true;
    // show where the bus is and where it is going, not the stretch it has done
    const ahead = j.stops.slice(Math.max(0, next - 1));
    const bounds = new LngLatBounds();
    for (const s of ahead.length ? ahead : j.stops) bounds.extend([s.lng, s.lat]);
    if (this.vehicle) bounds.extend([this.vehicle.lng, this.vehicle.lat]);
    const wide = matchMedia('(min-width: 900px)').matches;
    // on a wide screen the panels float over the map
    this.map.fitBounds(bounds, { padding: wide ? { top: 70, bottom: 50, left: 490, right: 430 } : 40, maxZoom: 15, duration: 600 });
    const focus = rows[Math.max(0, next - 1)];
    if (focus) this.el.stops.scrollTop = focus.offsetTop - this.el.stops.offsetTop;
  }

  private renderSummary() {
    const j = this.journey!;
    const nowMs = this.now();
    const next = nextStopIndex(j.stops, nowMs);
    const first = j.stops[0];
    const upcoming = j.stops[next];
    // the same estimate as the list below, not the bus's own (usually staler) delay report
    const delaySeconds = upcoming ? (upcoming.expected - upcoming.aimed) / 1000 : (this.vehicle?.delay ?? 0);
    this.el.summary.dataset.live = String(!!this.vehicle);
    this.el.summary.textContent = this.vehicle ? t.tripLive(t.busDelay(delaySeconds))
      : next >= j.stops.length ? t.tripDone
      : next === 0 && first ? t.tripNotStarted(first.name, clock(first.expected))
      : t.tripNoPosition;
  }
}
