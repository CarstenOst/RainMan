import { describe, expect, it } from 'vitest';
import { type Arrival, type Call, decodePolyline, type JourneyStop, onePerBus, type Vehicle, type VehicleStatus } from '../sources/entur';
import {
  activePicks, busesToShow, compareLines, delayMinutes, destinationKey, destinationsFrom, directTrips, minutesUntil, nextStopIndex,
  pickedDepartures, unknownDirections, wantedLines,
} from './model';

const T0 = Date.parse('2026-12-08T16:00:00+01:00');
const min = (m: number) => T0 + m * 60_000;

const call = (journeyId: string, lineId: string, publicCode: string, destination: string, at: number, late = 0, direction = 'outbound'): Call => ({
  journeyId, lineId, publicCode, destination, direction, quay: 'C', aimed: min(at - late), expected: min(at), realtime: true,
});
const bus = (id: string, journeyId: string | null, publicCode: string | null = 'M1', status: VehicleStatus | null = 'IN_PROGRESS', updated = T0): Vehicle => ({
  id, journeyId, status, lineId: publicCode && `AKT:Line:${publicCode}`, publicCode, destination: '',
  lng: 8, lat: 58.15, bearing: 90, delay: 0, updated,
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

  // which way each trip runs: from the departures, and looked up for the rest
  const directions = new Map([...soon.map((c) => [c.journeyId, c.direction] as const), ['elsewhere', 'outbound'], ['back', 'inbound']]);

  it('shows every bus going the picked way on a picked line, yours first: the ones leaving your stop', () => {
    const picks = activePicks(new Set([destinationKey(m1('', 0)), destinationKey(l12('', 0))]), dests);
    const calls = pickedDepartures(soon, picks);
    // j4 has no bus on the road yet, but it is still a departure you want
    expect(calls.map((c) => c.journeyId)).toEqual(['j1', 'j3', 'j4']);
    const lines = wantedLines(picks);
    expect(lines).toEqual([{ lineId: 'AKT:Line:12', direction: 'outbound' }, { lineId: 'AKT:Line:M1', direction: 'outbound' }]);
    const shown = busesToShow([...vehicles, bus('v8', 'back'), bus('v7', 'not looked up')], soon, { lines, calls }, directions);
    // v2 runs M1 to a different sign and v9 has passed your stop: the same way, just not yours.
    // v8 runs M1 the other way, and v7's way isn't known yet
    expect(shown.map((b) => [b.vehicle.id, b.mine, b.eta])).toEqual([
      ['v1', true, min(4)], ['v3', true, min(6)], ['v2', false, null], ['v9', false, null],
    ]);
  });

  it('shows both ways when Entur does not say which way a line runs', () => {
    const shown = busesToShow([bus('v8', 'back')], soon, { lines: [{ lineId: 'AKT:Line:M1', direction: 'unknown' }], calls: [] }, directions);
    expect(shown.map((b) => b.vehicle.id)).toEqual(['v8']);
  });

  it('keeps a bus assigned to your trip, but not one assigned to another trip', () => {
    // an assigned bus can still be driving its trip before, the other way
    const assigned = [bus('v1', 'j1', 'M1', 'ASSIGNED'), bus('v9', 'elsewhere', 'M1', 'ASSIGNED'), bus('v6', 'elsewhere', 'M1', 'AT_ORIGIN')];
    const lines = [{ lineId: 'AKT:Line:M1', direction: 'outbound' }];
    const shown = busesToShow(assigned, soon, { lines, calls: [m1('j1', 4)] }, directions);
    expect(shown.map((b) => [b.vehicle.id, b.mine])).toEqual([['v1', true], ['v6', false]]);
  });

  it('leaves out buses on other lines', () => {
    const shown = busesToShow(vehicles, soon, { lines: [{ lineId: 'AKT:Line:12', direction: 'outbound' }], calls: [l12('j3', 6)] }, directions);
    expect(shown.map((b) => b.vehicle.id)).toEqual(['v3']);
  });

  it('looks up the direction only for buses on the wanted lines', () => {
    const wanted = { lines: [{ lineId: 'AKT:Line:M1', direction: 'outbound' }], calls: [] };
    const more = [...vehicles, bus('v7', 'new'), bus('v5', 'new'), bus('v4', 'new 12', '12')];
    expect(unknownDirections(more, wanted, directions)).toEqual(['new']);
  });

  it('uses the first time a loop line passes the stop', () => {
    const loop = [l12('j3', 20), l12('j3', 6)];
    const picks = activePicks(new Set([destinationKey(l12('', 0))]), dests);
    const calls = pickedDepartures(loop, picks);
    expect(calls).toHaveLength(1);
    expect(busesToShow([bus('v3', 'j3', '12')], loop, { lines: wantedLines(picks), calls }, directions)[0].eta).toBe(min(6));
  });

  it('ignores picks this stop does not serve', () => {
    expect(activePicks(new Set(['AKT:Line:99|Somewhere else']), dests)).toEqual([]);
  });
});

describe('onePerBus', () => {
  it('keeps the trip a bus is driving when it is reported on two', () => {
    const reports = [
      bus('a', 'done', 'M2', 'COMPLETED'), bus('a', 'next', 'M2', 'AT_ORIGIN'), // finished one trip, waiting to start the next
      bus('b', 'next', 'M2', 'ASSIGNED'), bus('b', 'now', 'M2', 'IN_PROGRESS'),
      bus('c', 'old', 'M2', 'IN_PROGRESS', T0 - 60_000), bus('c', 'new', 'M2', 'IN_PROGRESS', T0),
      bus('d', 'gone', 'M2', 'CANCELLED'),
      bus('e', 'x', 'M2', null),
    ];
    expect(onePerBus(reports).map((v) => [v.id, v.journeyId])).toEqual([['a', 'next'], ['b', 'now'], ['c', 'new'], ['e', 'x']]);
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
    stopId: `s${at}`, name: `Stop ${at}`, destination: 'Voiebyen', lng: 8, lat: 58, aimed: min(at - late), expected: min(at), actual: actual === null ? null : min(actual), cancelled: false,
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
