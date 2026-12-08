import type { Arrival, Call, Departures, JourneyStop, Vehicle } from '../sources/entur';

/** A line and the destination on its sign, as served from your stop. */
export interface Destination {
  key: string;
  lineId: string;
  publicCode: string;
  destination: string;
  /** Which way it runs on the line, as on its calls. */
  direction: string;
  quay: string;
  /** Expected departures in the next 90 min, ms since epoch, soonest first. */
  next: number[];
}

/** A bus from your stop that gets you to a favorite without changing. */
export interface Trip {
  call: Call;
  arrival: Arrival;
}

/** A line one way: M2 towards Voiebyen, not M2 towards Hånes. */
export interface LineDirection {
  lineId: string;
  /** '' or 'unknown' when Entur doesn't say: then both ways count. */
  direction: string;
}

/** What you filter for: the lines (each one way) to show, and the departures from your stop you'd take. */
export interface Wanted {
  lines: LineDirection[];
  calls: Call[];
}

/** Each line and direction once. */
export function wantedLines(items: LineDirection[]): LineDirection[] {
  const byKey = new Map(items.map(({ lineId, direction }) => [`${lineId}|${direction}`, { lineId, direction }]));
  return [...byKey.values()].sort((a, b) => a.lineId.localeCompare(b.lineId) || a.direction.localeCompare(b.direction));
}

/** The bus is driving the trip it reports, not waiting to start it or finishing the one before. */
export const hasStarted = (v: Vehicle) => v.status === null || v.status === 'IN_PROGRESS' || v.status === 'OFF_ROUTE';

export interface Bus {
  vehicle: Vehicle;
  /** One you want: it leaves your stop for where you're going. */
  mine: boolean;
  /** When it leaves your stop, ms since epoch; null when it doesn't call there soon. */
  eta: number | null;
}

/** Picks are stored by line id and sign text, so they carry over to other stops on the line. */
export const destinationKey = (c: { lineId: string; destination: string }) => `${c.lineId}|${c.destination}`;

/** Bus-sign order: 2, 10, 100, 100E, M1, M2. */
export const compareLines = (a: string, b: string) => a.localeCompare(b, 'nb', { numeric: true });

export function destinationsFrom(dep: Departures): Destination[] {
  const byKey = new Map<string, Destination>();
  const add = (c: Call) => {
    const key = destinationKey(c);
    let d = byKey.get(key);
    if (!d) byKey.set(key, (d = { key, lineId: c.lineId, publicCode: c.publicCode, destination: c.destination, direction: c.direction, quay: c.quay, next: [] }));
    return d;
  };
  for (const c of dep.destinations) add(c);
  for (const c of dep.soon) add(c).next.push(c.expected);
  for (const d of byKey.values()) d.next.sort((a, b) => a - b);
  return [...byKey.values()].sort((a, b) => compareLines(a.publicCode, b.publicCode) || a.destination.localeCompare(b.destination, 'nb'));
}

/** The picks this stop serves. Picks made at other stops stay stored but don't filter here. */
export function activePicks(picked: ReadonlySet<string>, destinations: Destination[]): Destination[] {
  return destinations.filter((d) => picked.has(d.key));
}

/** Departures for the picked destinations, soonest first, each trip once. */
export function pickedDepartures(soon: Call[], picks: Destination[]): Call[] {
  const keys = new Set(picks.map((p) => p.key));
  return firstPerJourney(soon.filter((c) => keys.has(destinationKey(c))));
}

function firstPerJourney(calls: Call[]): Call[] {
  const first = new Map<string, Call>();
  for (const c of calls) {
    const prev = first.get(c.journeyId);
    if (!prev || c.expected < prev.expected) first.set(c.journeyId, c);
  }
  return [...first.values()].sort((a, b) => a.expected - b.expected);
}

/**
 * Departures that reach one of the favorite's stops later on the same trip: no change of bus,
 * and the right direction (a line passing both stops the other way arrives before it leaves).
 */
export function directTrips(soon: Call[], arrivals: Arrival[]): Trip[] {
  const byJourney = new Map<string, Arrival[]>();
  for (const a of arrivals) byJourney.set(a.journeyId, [...(byJourney.get(a.journeyId) ?? []), a]);
  const trips: Trip[] = [];
  for (const call of firstPerJourney(soon)) {
    const later = byJourney.get(call.journeyId)?.filter((a) => a.expected > call.expected);
    if (later?.length) trips.push({ call, arrival: later.reduce((a, b) => (b.expected < a.expected ? b : a)) });
  }
  return trips;
}

/** When each trip leaves your stop. */
export function etaByJourney(calls: Call[]): Map<string, number> {
  const eta = new Map<string, number>();
  for (const c of calls) {
    const prev = eta.get(c.journeyId);
    if (prev === undefined || c.expected < prev) eta.set(c.journeyId, c.expected);
  }
  return eta;
}

const anyDirection = (direction: string) => direction === '' || direction === 'unknown';

/**
 * The buses to draw. With no filter (null), every bus in service. With one, every bus going the
 * wanted way on the wanted lines; the ones running a trip you'd take from your stop are yours,
 * soonest first. Buses that have passed your stop stay on the map but aren't yours. `directions`
 * says which way each trip runs; a bus whose direction isn't known yet is left out.
 */
export function busesToShow(vehicles: Vehicle[], soon: Call[], wanted: Wanted | null, directions: ReadonlyMap<string, string> = new Map()): Bus[] {
  const inService = vehicles.filter((v) => v.publicCode && v.journeyId);
  if (!wanted) {
    const anyEta = etaByJourney(soon);
    return inService.map((vehicle) => ({ vehicle, mine: false, eta: anyEta.get(vehicle.journeyId!) ?? null }));
  }
  const mineEta = etaByJourney(wanted.calls);
  const goesTheWay = (v: Vehicle) =>
    wanted.lines.some((l) => l.lineId === v.lineId && (anyDirection(l.direction) || directions.get(v.journeyId!) === l.direction));
  const buses: Bus[] = [];
  for (const vehicle of inService) {
    const eta = mineEta.get(vehicle.journeyId!);
    if (eta !== undefined) buses.push({ vehicle, mine: true, eta });
    // an assigned bus may still be on its trip before, going the other way
    else if (vehicle.status !== 'ASSIGNED' && goesTheWay(vehicle)) buses.push({ vehicle, mine: false, eta: null });
  }
  // yours first, by when they reach you
  return buses.sort((a, b) => (a.eta ?? Infinity) - (b.eta ?? Infinity));
}

/** Trips of buses on the wanted lines whose direction we still need to look up. */
export function unknownDirections(vehicles: Vehicle[], wanted: Wanted, directions: ReadonlyMap<string, string>): string[] {
  const lines = new Set(wanted.lines.map((l) => l.lineId));
  const ids = vehicles.filter((v) => v.journeyId && lines.has(v.lineId!) && !directions.has(v.journeyId)).map((v) => v.journeyId!);
  return [...new Set(ids)];
}

/** Whole minutes until `ms`, never negative. */
export const minutesUntil = (ms: number, nowMs: number) => Math.max(0, Math.round((ms - nowMs) / 60_000));

/** Whole minutes behind the timetable; negative when early. */
export const delayMinutes = (aimed: number, expected: number) => Math.round((expected - aimed) / 60_000);

/** A stop counts as passed once the bus has actually left it, or its time is over half a minute gone. */
export const isPassed = (s: JourneyStop, nowMs: number) => s.actual !== null || s.expected < nowMs - 30_000;

/** Index of the stop the bus is heading for; stops.length when the trip is over. */
export function nextStopIndex(stops: JourneyStop[], nowMs: number): number {
  let next = 0;
  stops.forEach((s, i) => {
    if (isPassed(s, nowMs)) next = i + 1;
  });
  return next;
}
