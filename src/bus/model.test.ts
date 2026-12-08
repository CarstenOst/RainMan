import { describe, expect, it } from 'vitest';
import { type Arrival, type Call, decodePolyline, type JourneyStop, type Vehicle } from '../sources/entur';
import {
  activePicks, busesToShow, compareLines, delayMinutes, destinationKey, destinationsFrom, directTrips, minutesUntil, nextStopIndex,
  pickedDepartures,
} from './model';

const T0 = Date.parse('2026-12-08T16:00:00+01:00');
const min = (m: number) => T0 + m * 60_000;

const call = (journeyId: string, lineId: string, publicCode: string, destination: string, at: number, late = 0): Call => ({
  journeyId, lineId, publicCode, destination, quay: 'C', aimed: min(at - late), expected: min(at), realtime: true,
});
const bus = (id: string, journeyId: string | null, publicCode: string | null = 'M1'): Vehicle => ({
  id, journeyId, lineId: publicCode && `AKT:Line:${publicCode}`, publicCode, destination: '',
  lng: 8, lat: 58.15, bearing: 90, delay: 0, updated: T0,
});
const arrival = (journeyId: string, at: number, stopId = 'dest'): Arrival => ({ journeyId, stopId, aimed: min(at), expected: min(at) });

const m1 = (j: string, at: number) => call(j, 'AKT:Line:M1', 'M1', 'Sørlandssenteret', at);
const m1Ikea = (j: string, at: number) => call(j, 'AKT:Line:M1', 'M1', 'Sørlandssenteret - IKEA', at);
const l12 = (j: string, at: number) => call(j, 'AKT:Line:12', '12', 'Justvik', at);

describe('destinationsFrom', () => {
  it('lists each line and sign once, in bus-sign order, with the departures coming up', () => {
    const dests = destinationsFrom({
      stopId: 's',
      destinations: [m1('a', 5), l12('b', 3), m1Ikea('c', 200), call('d', 'AKT:Line:100E', '100E', 'Arendal', 9), call('e', 'AKT:Line:2', '2', 'Vågsbygd', 1)],
      soon: [m1('f', 25), m1('a', 5), l12('b', 3)],
    });
    expect(dests.map((d) => `${d.publicCode} ${d.destination}`)).toEqual([
      '2 Vågsbygd', '12 Justvik', '100E Arendal', 'M1 Sørlandssenteret', 'M1 Sørlandssenteret - IKEA',
    ]);
    expect(dests.find((d) => d.publicCode === 'M1')!.next).toEqual([min(5), min(25)]);
    // nothing in the next 90 min, but still somewhere you can go from here
    expect(dests.at(-1)!.next).toEqual([]);
  });

  it('sorts line codes like a bus sign', () => {
    expect(['M2', '100', '10', '100E', '2', 'M1'].sort(compareLines)).toEqual(['2', '10', '100', '100E', 'M1', 'M2']);
  });
});

describe('busesToShow', () => {
  const soon = [m1('j1', 4), m1Ikea('j2', 9), l12('j3', 6), m1('j4', 30)];
  const vehicles = [bus('v1', 'j1'), bus('v2', 'j2'), bus('v3', 'j3', '12'), bus('v9', 'elsewhere'), bus('v0', null, null)];
  const dests = destinationsFrom({ stopId: 's', destinations: soon, soon });

  it('shows every bus in service when nothing is wanted, with times for the ones coming here', () => {
    const shown = busesToShow(vehicles, soon, null);
    expect(shown.map((b) => b.vehicle.id)).toEqual(['v1', 'v2', 'v3', 'v9']);
    expect(shown.every((b) => !b.mine)).toBe(true);
    expect(shown.find((b) => b.vehicle.id === 'v9')!.eta).toBeNull();
    expect(shown.find((b) => b.vehicle.id === 'v1')!.eta).toBe(min(4));
  });

  it('shows every bus on a picked line, yours first: the ones leaving your stop for a pick', () => {
    const picks = activePicks(new Set([destinationKey(m1('', 0)), destinationKey(l12('', 0))]), dests);
    const calls = pickedDepartures(soon, picks);
    // j4 has no bus on the road yet, but it is still a departure you want
    expect(calls.map((c) => c.journeyId)).toEqual(['j1', 'j3', 'j4']);
    const shown = busesToShow(vehicles, soon, { lineIds: ['AKT:Line:12', 'AKT:Line:M1'], calls });
    // v2 runs M1 to a different sign and v9 has passed your stop: still M1 buses, just not yours
    expect(shown.map((b) => [b.vehicle.id, b.mine, b.eta])).toEqual([
      ['v1', true, min(4)], ['v3', true, min(6)], ['v2', false, null], ['v9', false, null],
    ]);
  });

  it('leaves out buses on other lines', () => {
    const shown = busesToShow(vehicles, soon, { lineIds: ['AKT:Line:12'], calls: [l12('j3', 6)] });
    expect(shown.map((b) => b.vehicle.id)).toEqual(['v3']);
  });

  it('uses the first time a loop line passes the stop', () => {
    const loop = [l12('j3', 20), l12('j3', 6)];
    const picks = activePicks(new Set([destinationKey(l12('', 0))]), dests);
    const calls = pickedDepartures(loop, picks);
    expect(calls).toHaveLength(1);
    expect(busesToShow([bus('v3', 'j3', '12')], loop, { lineIds: ['AKT:Line:12'], calls })[0].eta).toBe(min(6));
  });

  it('ignores picks this stop does not serve', () => {
    expect(activePicks(new Set(['AKT:Line:99|Somewhere else']), dests)).toEqual([]);
  });
});

describe('directTrips', () => {
  it('keeps trips that reach the favorite after leaving your stop, with the first arrival', () => {
    const soon = [m1('out', 5), m1('back', 7), l12('other', 3), m1('out', 40)];
    const arrivals = [
      arrival('out', 25, 'vest'), arrival('out', 26, 'terminal'),
      arrival('back', 2), // the same line the other way: it was there before it reached you
    ];
    const trips = directTrips(soon, arrivals);
    expect(trips.map((t) => [t.call.journeyId, t.call.expected, t.arrival.stopId])).toEqual([['out', min(5), 'vest']]);
  });
});

describe('times along a trip', () => {
  const stop = (at: number, actual: number | null = null, late = 0): JourneyStop => ({
    stopId: `s${at}`, name: `Stop ${at}`, lng: 8, lat: 58, aimed: min(at - late), expected: min(at), actual: actual === null ? null : min(actual), cancelled: false,
  });

  it('counts the delay against the timetable', () => {
    expect(delayMinutes(min(10), min(12))).toBe(2);
    expect(delayMinutes(min(10), min(9) + 20_000)).toBe(-1);
    expect(delayMinutes(min(10), min(10) + 20_000)).toBe(0);
  });

  it('finds the stop the bus is heading for', () => {
    // left stop 1 for real; stop 2 is expected now, stop 3 later
    expect(nextStopIndex([stop(-5, -4), stop(0), stop(5)], T0)).toBe(1);
    expect(nextStopIndex([stop(-5, -4), stop(-2), stop(5)], T0)).toBe(2);
    expect(nextStopIndex([stop(-5, -4), stop(-2, -1)], T0)).toBe(2);
  });
});

it('decodes the route shape Entur sends', () => {
  // the reference example from Google's polyline documentation
  expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([[-120.2, 38.5], [-120.95, 40.7], [-126.453, 43.252]]);
});

it('counts minutes until a departure, never below zero', () => {
  expect(minutesUntil(min(4) + 20_000, T0)).toBe(4);
  expect(minutesUntil(min(-2), T0)).toBe(0);
});
