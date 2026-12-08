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
  /** Platform letter at the stop, '' when there is none. */
  quay: string;
  /** Expected departure, ms since epoch. */
  expected: number;
  realtime: boolean;
}

export interface Departures {
  stopId: string;
  /** One call per line and destination over the next 12 h: everywhere you can go from here. */
  destinations: Call[];
  /** Every departure in the next 90 min, to match live buses and show when they leave. */
  soon: Call[];
}

export interface Vehicle {
  id: string;
  /** The trip the bus is running; null when it is not in service. */
  journeyId: string | null;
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

const NEAREST = `query($lat: Float!, $lng: Float!) {
  nearest(latitude: $lat, longitude: $lng, maximumDistance: 1000, maximumResults: 8,
          filterByPlaceTypes: [stopPlace], filterByModes: [bus, coach]) {
    edges { node { distance place { ... on StopPlace { id name latitude longitude } } } }
  }
}`;

interface NearestJson {
  nearest: { edges: { node: { distance: number; place: { id?: string; name?: string; latitude?: number; longitude?: number } } }[] };
}

/** Bus stops within 1 km, nearest first. */
export async function fetchNearbyStops(p: LngLat, signal?: AbortSignal): Promise<Stop[]> {
  // 4 decimals ≈ 10 m: the nearest stop can be 50 m away in a city
  const lat = Number(p.lat.toFixed(4));
  const lng = Number(p.lng.toFixed(4));
  const data = await graphql<NearestJson>(JOURNEY_PLANNER, NEAREST, { lat, lng }, signal);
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
  expectedDepartureTime realtime
  destinationDisplay { frontText }
  quay { publicCode }
  serviceJourney { id line { id publicCode } }
}`;

interface CallJson {
  expectedDepartureTime: string;
  realtime: boolean;
  destinationDisplay: { frontText: string | null } | null;
  quay: { publicCode: string | null } | null;
  serviceJourney: { id: string; line: { id: string; publicCode: string | null } };
}

const toCall = (c: CallJson): Call => ({
  journeyId: c.serviceJourney.id,
  lineId: c.serviceJourney.line.id,
  publicCode: c.serviceJourney.line.publicCode ?? '',
  destination: c.destinationDisplay?.frontText ?? '',
  quay: c.quay?.publicCode ?? '',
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

// --- live vehicles -----------------------------------------------------------------------------

const VEHICLE_FIELDS = `fragment v on VehicleUpdate {
  vehicleId destinationName bearing delay lastUpdatedEpochSecond
  line { lineRef publicCode }
  serviceJourney { id }
  location { latitude longitude }
}`;

interface VehicleJson {
  vehicleId: string;
  destinationName: string | null;
  bearing: number | null;
  delay: number | null;
  lastUpdatedEpochSecond: number;
  line: { lineRef: string | null; publicCode: string | null } | null;
  serviceJourney: { id: string } | null;
  location: { latitude: number; longitude: number } | null;
}

function toVehicles(lists: VehicleJson[][]): Vehicle[] {
  const byId = new Map<string, Vehicle>();
  for (const v of lists.flat()) {
    if (!v.location) continue;
    byId.set(v.vehicleId, {
      id: v.vehicleId,
      journeyId: v.serviceJourney?.id ?? null,
      lineId: v.line?.lineRef ?? null,
      publicCode: v.line?.publicCode || null,
      destination: v.destinationName ?? '',
      lng: v.location.longitude,
      lat: v.location.latitude,
      bearing: Number.isFinite(v.bearing) ? v.bearing : null,
      delay: v.delay ?? 0,
      updated: v.lastUpdatedEpochSecond * 1000,
    });
  }
  return [...byId.values()];
}

// Buses whose last report is older than this are parked or have lost their tracker
const MAX_AGE = 'PT5M';

/** Every bus inside the box. */
export async function fetchVehiclesIn(bounds: Bounds, signal?: AbortSignal): Promise<Vehicle[]> {
  const [minLon, minLat, maxLon, maxLat] = bounds;
  const query = `query($box: BoundingBox!) { vehicles(boundingBox: $box, mode: BUS, maxDataAge: "${MAX_AGE}") { ...v } } ${VEHICLE_FIELDS}`;
  const data = await graphql<{ vehicles: VehicleJson[] }>(VEHICLES, query, { box: { minLat, minLon, maxLat, maxLon } }, signal);
  return toVehicles([data.vehicles]);
}

/** Every bus on these lines, wherever it is. */
export async function fetchVehiclesOnLines(lineIds: string[], signal?: AbortSignal): Promise<Vehicle[]> {
  if (!lineIds.length) return [];
  // one aliased field per line: the API filters by a single lineRef
  const params = lineIds.map((_, i) => `$l${i}: String`).join(', ');
  const fields = lineIds.map((_, i) => `l${i}: vehicles(lineRef: $l${i}, maxDataAge: "${MAX_AGE}") { ...v }`).join(' ');
  const variables = Object.fromEntries(lineIds.map((id, i) => [`l${i}`, id]));
  const data = await graphql<Record<string, VehicleJson[]>>(VEHICLES, `query(${params}) { ${fields} } ${VEHICLE_FIELDS}`, variables, signal);
  return toVehicles(Object.values(data));
}

// --- place search ------------------------------------------------------------------------------

interface GeocoderJson {
  features: { geometry: { coordinates: [number, number] }; properties: { label?: string; name?: string; layer?: string } }[];
}

/** Addresses, places and stops in Norway, the ones near `focus` first. */
export async function searchPlaces(text: string, focus: LngLat | null, language: string, signal?: AbortSignal): Promise<Place[]> {
  const params = new URLSearchParams({ text, size: '6', lang: language });
  if (focus) {
    // ~1 km is enough to rank nearby matches first
    params.set('focus.point.lat', focus.lat.toFixed(2));
    params.set('focus.point.lon', focus.lng.toFixed(2));
  }
  const res = await fetch(`${GEOCODER}?${params}`, { headers: HEADERS, signal });
  if (!res.ok) throw new Error(`Entur geocoder: HTTP ${res.status}`);
  const json = (await res.json()) as GeocoderJson;
  return json.features.map((f) => ({
    label: f.properties.label ?? f.properties.name ?? '',
    kind: f.properties.layer === 'venue' ? 'stop' : 'place',
    lng: f.geometry.coordinates[0],
    lat: f.geometry.coordinates[1],
  }));
}
