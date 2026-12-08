import type { LngLat } from '../geo';

// Entur, Norway's national journey planner, carries timetables and live data for every operator,
// AKT in Agder included. The APIs are keyless, the data is open (NLOD) and every endpoint sends
// Access-Control-Allow-Origin: *. Entur asks each client to name itself in ET-Client-Name
// ("<company>-<application>"); anonymous clients get stricter rate limits.
const CLIENT_NAME = 'rainman-web';
const JOURNEY_PLANNER = 'https://api.entur.io/journey-planner/v3/graphql';
const VEHICLES = 'https://api.entur.io/realtime/v2/vehicles/graphql';
const GEOCODER = 'https://api.entur.io/geocoder/v1/autocomplete';
const HEADERS = { 'ET-Client-Name': CLIENT_NAME };

export interface Stop {
  id: string;
  name: string;
  lng: number;
  lat: number;
  /** Metres from where you are. */
  distance: number;
}

/** A departure from your stop. */
export interface Call {
  journeyId: string;
  lineId: string;
  /** What the bus sign says: "M1", "100E". */
  publicCode: string;
  destination: string;
  /** Which way the trip runs on its line: Entur's 'outbound', 'inbound' and so on; '' when unknown. */
  direction: string;
  /** Platform letter at the stop, '' when there is none. */
  quay: string;
  /** Timetabled departure, ms since epoch. */
  aimed: number;
  /** Expected departure, ms since epoch. */
  expected: number;
  realtime: boolean;
}

/** A trip reaching a stop you want to go to. */
export interface Arrival {
  journeyId: string;
  stopId: string;
  aimed: number;
  expected: number;
}

/** A stop on a trip. Times are departures, except at the last stop where they are arrivals. */
export interface JourneyStop {
  stopId: string;
  name: string;
  /** What the bus sign says from this stop on: it can change along the way. */
  destination: string;
  lng: number;
  lat: number;
  aimed: number;
  expected: number;
  /** When the bus actually left (or reached the last stop); null until it has. */
  actual: number | null;
  cancelled: boolean;
}

export interface Journey {
  id: string;
  lineId: string;
  publicCode: string;
  destination: string;
  /** The road the bus drives, [lng, lat]; empty when Entur has no shape for it. */
  shape: [number, number][];
  stops: JourneyStop[];
}

export interface Departures {
  stopId: string;
  /** One call per line and destination over the next 12 h: everywhere you can go from here. */
  destinations: Call[];
  /** Every departure in the next 90 min, to match live buses and show when they leave. */
  soon: Call[];
}

/** How far the bus is with its trip. ASSIGNED buses can still be driving their previous trip. */
export type VehicleStatus = 'ASSIGNED' | 'AT_ORIGIN' | 'IN_PROGRESS' | 'OFF_ROUTE' | 'COMPLETED' | 'CANCELLED';

export interface Vehicle {
  id: string;
  /** The trip the bus is running, or will run next; null when it is not in service. */
  journeyId: string | null;
  /** null when the operator doesn't say. */
  status: VehicleStatus | null;
  lineId: string | null;
  publicCode: string | null;
  destination: string;
  lng: number;
  lat: number;
  /** Degrees clockwise from north, null when unknown. */
  bearing: number | null;
  /** Seconds behind the timetable; negative when early. */
  delay: number;
  updated: number;
}

export interface Place {
  /** Stop id for stops ("NSR:StopPlace:…"). */
  id: string;
  label: string;
  kind: 'stop' | 'place';
  lng: number;
  lat: number;
}

/** West, south, east, north. */
export type Bounds = [number, number, number, number];

async function graphql<T>(url: string, query: string, variables: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { ...HEADERS, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query, variables }),
    signal,
  });
  if (!res.ok) throw new Error(`Entur: HTTP ${res.status}`);
  const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
  if (json.errors?.length || !json.data) throw new Error(`Entur: ${json.errors?.[0]?.message ?? 'no data'}`);
  return json.data;
}

// --- stops and departures ----------------------------------------------------------------------

const NEAREST = `query($lat: Float!, $lng: Float!, $max: Float!) {
  nearest(latitude: $lat, longitude: $lng, maximumDistance: $max, maximumResults: 8,
          filterByPlaceTypes: [stopPlace], filterByModes: [bus, coach]) {
    edges { node { distance place { ... on StopPlace { id name latitude longitude } } } }
  }
}`;

interface NearestJson {
  nearest: { edges: { node: { distance: number; place: { id?: string; name?: string; latitude?: number; longitude?: number } } }[] };
}

/** Bus stops within `maxMetres`, nearest first. */
export async function fetchNearbyStops(p: LngLat, maxMetres = 1000, signal?: AbortSignal): Promise<Stop[]> {
  // 4 decimals ≈ 10 m: the nearest stop can be 50 m away in a city
  const lat = Number(p.lat.toFixed(4));
  const lng = Number(p.lng.toFixed(4));
  const data = await graphql<NearestJson>(JOURNEY_PLANNER, NEAREST, { lat, lng, max: maxMetres }, signal);
  const stops: Stop[] = [];
  for (const { node } of data.nearest.edges) {
    const { id, name, latitude, longitude } = node.place;
    if (id && name && latitude !== undefined && longitude !== undefined) {
      stops.push({ id, name, lng: longitude, lat: latitude, distance: node.distance });
    }
  }
  return stops;
}

const DEPARTURES = `query($id: String!) {
  stopPlace(id: $id) {
    destinations: estimatedCalls(timeRange: 43200, numberOfDepartures: 200,
      numberOfDeparturesPerLineAndDestinationDisplay: 1, whiteListedModes: [bus, coach]) { ...call }
    soon: estimatedCalls(timeRange: 5400, numberOfDepartures: 150, whiteListedModes: [bus, coach]) { ...call }
  }
}
fragment call on EstimatedCall {
  aimedDepartureTime expectedDepartureTime realtime
  destinationDisplay { frontText }
  quay { publicCode }
  serviceJourney { id directionType line { id publicCode } }
}`;

interface CallJson {
  aimedDepartureTime: string;
  expectedDepartureTime: string;
  realtime: boolean;
  destinationDisplay: { frontText: string | null } | null;
  quay: { publicCode: string | null } | null;
  serviceJourney: { id: string; directionType: string | null; line: { id: string; publicCode: string | null } };
}

const toCall = (c: CallJson): Call => ({
  journeyId: c.serviceJourney.id,
  lineId: c.serviceJourney.line.id,
  publicCode: c.serviceJourney.line.publicCode ?? '',
  destination: c.destinationDisplay?.frontText ?? '',
  direction: c.serviceJourney.directionType ?? '',
  quay: c.quay?.publicCode ?? '',
  aimed: Date.parse(c.aimedDepartureTime),
  expected: Date.parse(c.expectedDepartureTime),
  realtime: c.realtime,
});

export async function fetchDepartures(stopId: string, signal?: AbortSignal): Promise<Departures> {
  const data = await graphql<{ stopPlace: { destinations: CallJson[]; soon: CallJson[] } | null }>(
    JOURNEY_PLANNER, DEPARTURES, { id: stopId }, signal,
  );
  return {
    stopId,
    destinations: data.stopPlace?.destinations.map(toCall) ?? [],
    soon: data.stopPlace?.soon.map(toCall) ?? [],
  };
}

interface ArrivalJson {
  aimedArrivalTime: string;
  expectedArrivalTime: string;
  serviceJourney: { id: string };
}

/** Every trip reaching these stops in the next 4 h, terminating ones included. */
export async function fetchArrivals(stopIds: string[], signal?: AbortSignal): Promise<Arrival[]> {
  if (!stopIds.length) return [];
  const params = stopIds.map((_, i) => `$s${i}: String!`).join(', ');
  const fields = stopIds
    .map((_, i) => `s${i}: stopPlace(id: $s${i}) { id estimatedCalls(timeRange: 14400, numberOfDepartures: 400, arrivalDeparture: both) {
      aimedArrivalTime expectedArrivalTime serviceJourney { id } } }`)
    .join(' ');
  const variables = Object.fromEntries(stopIds.map((id, i) => [`s${i}`, id]));
  const data = await graphql<Record<string, { id: string; estimatedCalls: ArrivalJson[] } | null>>(
    JOURNEY_PLANNER, `query(${params}) { ${fields} }`, variables, signal,
  );
  return Object.values(data).flatMap((stop) =>
    stop?.estimatedCalls.map((c) => ({
      journeyId: c.serviceJourney.id,
      stopId: stop.id,
      aimed: Date.parse(c.aimedArrivalTime),
      expected: Date.parse(c.expectedArrivalTime),
    })) ?? [],
  );
}

/** Which way each trip runs on its line ('outbound', 'inbound', …), for trips you only know by id. */
export async function fetchDirections(journeyIds: string[], signal?: AbortSignal): Promise<Map<string, string>> {
  const directions = new Map<string, string>();
  if (!journeyIds.length) return directions;
  const params = journeyIds.map((_, i) => `$j${i}: String!`).join(', ');
  const fields = journeyIds.map((_, i) => `j${i}: serviceJourney(id: $j${i}) { id directionType }`).join(' ');
  const variables = Object.fromEntries(journeyIds.map((id, i) => [`j${i}`, id]));
  const data = await graphql<Record<string, { id: string; directionType: string | null } | null>>(
    JOURNEY_PLANNER, `query(${params}) { ${fields} }`, variables, signal,
  );
  for (const sj of Object.values(data)) if (sj) directions.set(sj.id, sj.directionType ?? '');
  return directions;
}

const JOURNEY = `query($id: String!) {
  serviceJourney(id: $id) {
    id line { id publicCode }
    pointsOnLink { points }
    estimatedCalls {
      aimedArrivalTime expectedArrivalTime actualArrivalTime
      aimedDepartureTime expectedDepartureTime actualDepartureTime
      cancellation
      destinationDisplay { frontText }
      quay { name latitude longitude stopPlace { id } }
    }
  }
}`;

interface JourneyJson {
  serviceJourney: {
    id: string;
    line: { id: string; publicCode: string | null };
    pointsOnLink: { points: string | null } | null;
    estimatedCalls: {
      aimedArrivalTime: string;
      expectedArrivalTime: string;
      actualArrivalTime: string | null;
      aimedDepartureTime: string;
      expectedDepartureTime: string;
      actualDepartureTime: string | null;
      cancellation: boolean;
      destinationDisplay: { frontText: string | null } | null;
      quay: { name: string; latitude: number; longitude: number; stopPlace: { id: string } | null } | null;
    }[];
  } | null;
}

/** A trip's stops with timetabled, expected and actual times, and the road it drives. */
export async function fetchJourney(id: string, signal?: AbortSignal): Promise<Journey | null> {
  const sj = (await graphql<JourneyJson>(JOURNEY_PLANNER, JOURNEY, { id }, signal)).serviceJourney;
  if (!sj) return null;
  const calls = sj.estimatedCalls;
  const stops: JourneyStop[] = [];
  calls.forEach((c, i) => {
    if (!c.quay) return;
    const last = i === calls.length - 1;
    const actual = last ? c.actualArrivalTime : (c.actualDepartureTime ?? null);
    stops.push({
      stopId: c.quay.stopPlace?.id ?? '',
      name: c.quay.name,
      destination: c.destinationDisplay?.frontText ?? '',
      lng: c.quay.longitude,
      lat: c.quay.latitude,
      aimed: Date.parse(last ? c.aimedArrivalTime : c.aimedDepartureTime),
      expected: Date.parse(last ? c.expectedArrivalTime : c.expectedDepartureTime),
      actual: actual ? Date.parse(actual) : null,
      cancelled: c.cancellation,
    });
  });
  return {
    id: sj.id,
    lineId: sj.line.id,
    publicCode: sj.line.publicCode ?? '',
    destination: calls[0]?.destinationDisplay?.frontText ?? '',
    shape: sj.pointsOnLink?.points ? decodePolyline(sj.pointsOnLink.points) : [],
    stops,
  };
}

/** Google's encoded polyline format (precision 5), as [lng, lat] pairs. */
export function decodePolyline(encoded: string): [number, number][] {
  const points: [number, number][] = [];
  let i = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let shift = 0;
    let result = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(i++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && i < encoded.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (i < encoded.length) {
    lat += next();
    lng += next();
    points.push([lng / 1e5, lat / 1e5]);
  }
  return points;
}

// --- live vehicles -----------------------------------------------------------------------------

const VEHICLE_FIELDS = `fragment v on VehicleUpdate {
  vehicleId vehicleStatus destinationName bearing delay lastUpdatedEpochSecond
  line { lineRef publicCode }
  serviceJourney { id }
  location { latitude longitude }
}`;

interface VehicleJson {
  vehicleId: string;
  vehicleStatus: VehicleStatus | null;
  destinationName: string | null;
  bearing: number | null;
  delay: number | null;
  lastUpdatedEpochSecond: number;
  line: { lineRef: string | null; publicCode: string | null } | null;
  serviceJourney: { id: string } | null;
  location: { latitude: number; longitude: number } | null;
}

function toVehicle(v: VehicleJson): Vehicle[] {
  if (!v.location) return [];
  return [{
    id: v.vehicleId,
    journeyId: v.serviceJourney?.id ?? null,
    status: v.vehicleStatus ?? null,
    lineId: v.line?.lineRef ?? null,
    publicCode: v.line?.publicCode || null,
    destination: v.destinationName ?? '',
    lng: v.location.longitude,
    lat: v.location.latitude,
    bearing: Number.isFinite(v.bearing) ? v.bearing : null,
    delay: v.delay ?? 0,
    updated: v.lastUpdatedEpochSecond * 1000,
  }];
}

// Lower is closer to what the bus is doing now
const STATUS_RANK: Record<VehicleStatus, number> = { IN_PROGRESS: 0, OFF_ROUTE: 0, AT_ORIGIN: 1, ASSIGNED: 2, COMPLETED: 3, CANCELLED: 3 };

/**
 * One report per bus. A bus can be reported on two trips at once, say the one it just finished
 * and its next one, each with that trip's sign: keep the trip it is on now. Finished and
 * cancelled trips are dropped.
 */
export function onePerBus(reports: Vehicle[]): Vehicle[] {
  const rank = (v: Vehicle) => (v.status ? STATUS_RANK[v.status] ?? 0 : 0);
  const byId = new Map<string, Vehicle>();
  for (const v of reports) {
    if (v.status === 'COMPLETED' || v.status === 'CANCELLED') continue;
    const prev = byId.get(v.id);
    if (!prev || rank(v) < rank(prev) || (rank(v) === rank(prev) && v.updated > prev.updated)) byId.set(v.id, v);
  }
  return [...byId.values()];
}

// Buses whose last report is older than this are parked or have lost their tracker
const MAX_AGE = 'PT5M';

export interface VehicleFilter {
  /** Every bus inside the box. */
  bounds?: Bounds;
  /** Every bus on these lines, wherever it is. */
  lineIds?: string[];
  /** The buses running these trips. */
  journeyIds?: string[];
}

/** Buses matching any of the filters, in one request. */
export async function fetchVehicles(filter: VehicleFilter, signal?: AbortSignal): Promise<Vehicle[]> {
  const params: string[] = [];
  const fields: string[] = [];
  const variables: Record<string, unknown> = {};
  if (filter.bounds) {
    const [minLon, minLat, maxLon, maxLat] = filter.bounds;
    params.push('$box: BoundingBox!');
    fields.push(`box: vehicles(boundingBox: $box, mode: BUS, maxDataAge: "${MAX_AGE}") { ...v }`);
    variables.box = { minLat, minLon, maxLat, maxLon };
  }
  // one aliased field per line or trip: the API filters by a single one at a time
  filter.lineIds?.forEach((id, i) => {
    params.push(`$l${i}: String`);
    fields.push(`l${i}: vehicles(lineRef: $l${i}, maxDataAge: "${MAX_AGE}") { ...v }`);
    variables[`l${i}`] = id;
  });
  filter.journeyIds?.forEach((id, i) => {
    params.push(`$j${i}: String`);
    fields.push(`j${i}: vehicles(serviceJourneyId: $j${i}, maxDataAge: "${MAX_AGE}") { ...v }`);
    variables[`j${i}`] = id;
  });
  if (!fields.length) return [];
  const data = await graphql<Record<string, VehicleJson[]>>(VEHICLES, `query(${params.join(', ')}) { ${fields.join(' ')} } ${VEHICLE_FIELDS}`, variables, signal);
  return onePerBus(Object.values(data).flat().flatMap(toVehicle));
}

// --- place search ------------------------------------------------------------------------------

interface GeocoderJson {
  features: { geometry: { coordinates: [number, number] }; properties: { id?: string; label?: string; name?: string; layer?: string } }[];
}

/** Addresses, places and stops in Norway (or only stops), the ones near `focus` first. */
export async function searchPlaces(
  text: string, focus: LngLat | null, language: string, signal?: AbortSignal, stopsOnly = false,
): Promise<Place[]> {
  const params = new URLSearchParams({ text, size: '6', lang: language });
  if (stopsOnly) params.set('layers', 'venue');
  if (focus) {
    // ~1 km is enough to rank nearby matches first
    params.set('focus.point.lat', focus.lat.toFixed(2));
    params.set('focus.point.lon', focus.lng.toFixed(2));
  }
  const res = await fetch(`${GEOCODER}?${params}`, { headers: HEADERS, signal });
  if (!res.ok) throw new Error(`Entur geocoder: HTTP ${res.status}`);
  const json = (await res.json()) as GeocoderJson;
  return json.features.map((f) => ({
    id: f.properties.id ?? '',
    label: f.properties.label ?? f.properties.name ?? '',
    kind: f.properties.layer === 'venue' ? 'stop' : 'place',
    lng: f.geometry.coordinates[0],
    lat: f.geometry.coordinates[1],
  }));
}
