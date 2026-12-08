import type { Call, Departures, Vehicle } from '../sources/entur';

/** A line and the destination on its sign, as served from your stop. */
export interface Destination {
  key: string;
  lineId: string;
  publicCode: string;
  destination: string;
  quay: string;
  /** Expected departures in the next 90 min, ms since epoch, soonest first. */
  next: number[];
}

export interface Bus {
  vehicle: Vehicle;
  /** Picked by you: it stops at your stop on the way to a destination you chose. */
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
    if (!d) byKey.set(key, (d = { key, lineId: c.lineId, publicCode: c.publicCode, destination: c.destination, quay: c.quay, next: [] }));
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

/** First departure from the stop for each trip. */
function etaByJourney(calls: Call[], keep: (c: Call) => boolean): Map<string, number> {
  const eta = new Map<string, number>();
  for (const c of calls) {
    if (!keep(c)) continue;
    const prev = eta.get(c.journeyId);
    if (prev === undefined || c.expected < prev) eta.set(c.journeyId, c.expected);
  }
  return eta;
}

/**
 * The buses to draw. With no active picks, every bus in service. With picks, only buses already
 * running a trip that will still leave your stop for a picked destination: trips that haven't
 * started have no bus yet, and buses that have passed the stop drop out of the departures.
 */
export function busesToShow(vehicles: Vehicle[], soon: Call[], picks: Destination[]): Bus[] {
  const inService = vehicles.filter((v) => v.publicCode && v.journeyId);
  const anyEta = etaByJourney(soon, () => true);
  if (!picks.length) {
    return inService.map((vehicle) => ({ vehicle, mine: false, eta: anyEta.get(vehicle.journeyId!) ?? null }));
  }
  const keys = new Set(picks.map((p) => p.key));
  const mineEta = etaByJourney(soon, (c) => keys.has(destinationKey(c)));
  const buses: Bus[] = [];
  for (const vehicle of inService) {
    const eta = mineEta.get(vehicle.journeyId!);
    if (eta !== undefined) buses.push({ vehicle, mine: true, eta });
  }
  return buses.sort((a, b) => a.eta! - b.eta!);
}

/** Whole minutes until `ms`, never negative. */
export const minutesUntil = (ms: number, nowMs: number) => Math.max(0, Math.round((ms - nowMs) / 60_000));
