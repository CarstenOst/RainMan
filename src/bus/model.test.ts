import { describe, expect, it } from 'vitest';
import type { Call, Vehicle } from '../sources/entur';
import { activePicks, busesToShow, compareLines, destinationKey, destinationsFrom, minutesUntil } from './model';

const T0 = Date.parse('2026-12-08T16:00:00+01:00');
const min = (m: number) => T0 + m * 60_000;

const call = (journeyId: string, lineId: string, publicCode: string, destination: string, at: number): Call => ({
  journeyId, lineId, publicCode, destination, quay: 'C', expected: min(at), realtime: true,
});
const bus = (id: string, journeyId: string | null, publicCode: string | null = 'M1'): Vehicle => ({
  id, journeyId, lineId: publicCode && `AKT:Line:${publicCode}`, publicCode, destination: '',
  lng: 8, lat: 58.15, bearing: 90, delay: 0, updated: T0,
});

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

  it('shows every bus in service when nothing is picked, with times for the ones coming here', () => {
    const shown = busesToShow(vehicles, soon, []);
    expect(shown.map((b) => b.vehicle.id)).toEqual(['v1', 'v2', 'v3', 'v9']);
    expect(shown.every((b) => !b.mine)).toBe(true);
    expect(shown.find((b) => b.vehicle.id === 'v9')!.eta).toBeNull();
    expect(shown.find((b) => b.vehicle.id === 'v1')!.eta).toBe(min(4));
  });

  it('keeps only buses that will leave your stop for a picked destination, soonest first', () => {
    const picks = activePicks(new Set([destinationKey(m1('', 0)), destinationKey(l12('', 0))]), dests);
    const shown = busesToShow(vehicles, soon, picks);
    // v2 runs M1 too, but to a different sign; j4 has no bus on the road yet
    expect(shown.map((b) => [b.vehicle.id, b.eta])).toEqual([['v1', min(4)], ['v3', min(6)]]);
    expect(shown.every((b) => b.mine)).toBe(true);
  });

  it('uses the first time a loop line passes the stop', () => {
    const loop = [l12('j3', 20), l12('j3', 6)];
    const picks = activePicks(new Set([destinationKey(l12('', 0))]), dests);
    expect(busesToShow([bus('v3', 'j3', '12')], loop, picks)[0].eta).toBe(min(6));
  });

  it('ignores picks this stop does not serve', () => {
    const picks = activePicks(new Set(['AKT:Line:99|Somewhere else']), dests);
    expect(picks).toEqual([]);
    expect(busesToShow(vehicles, soon, picks)).toHaveLength(4);
  });
});

it('counts minutes until a departure, never below zero', () => {
  expect(minutesUntil(min(4) + 20_000, T0)).toBe(4);
  expect(minutesUntil(min(-2), T0)).toBe(0);
});
