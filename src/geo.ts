export interface LngLat {
  lng: number;
  lat: number;
}

/**
 * The radar is analysed on a 2×2 block of 512 px tiles at zoom 6. That has the same pixel size as
 * zoom 7 (RainViewer's maximum) with a quarter of the requests: ~0.6 km/px at 60°N, ~625 km across.
 */
export const ZOOM = 6;
export const TILE_PX = 512;
export const GRID_PX = 2 * TILE_PX;
const WORLD_TILES = 2 ** ZOOM;
const EARTH_CIRCUMFERENCE_KM = 40075.016686;
const MAX_LAT = 85.0511;

export interface Block {
  /** Top-left tile of the block; tx0 is not wrapped so the block stays contiguous across 180°. */
  tx0: number;
  ty0: number;
}

export const clampLat = (lat: number) => Math.max(-MAX_LAT, Math.min(MAX_LAT, lat));

/** Web Mercator in the 0…1 world square (MapLibre's MercatorCoordinate convention, y down). */
export const mercatorX = (lng: number) => (lng + 180) / 360;
export function mercatorY(lat: number): number {
  const s = Math.sin((clampLat(lat) * Math.PI) / 180);
  return 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI);
}
export const lngFromMercatorX = (x: number) => x * 360 - 180;
export const latFromMercatorY = (y: number) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;

/** The 2×2 tile block that keeps the point at least half a tile (~150 km at 60°N) from every edge. */
export function blockFor(p: LngLat): Block {
  const fx = mercatorX(p.lng) * WORLD_TILES;
  const fy = mercatorY(p.lat) * WORLD_TILES;
  return {
    tx0: Math.round(fx) - 1,
    ty0: Math.min(WORLD_TILES - 2, Math.max(0, Math.round(fy) - 1)),
  };
}

export const sameBlock = (a: Block | null, b: Block | null) => !!a && !!b && a.tx0 === b.tx0 && a.ty0 === b.ty0;
export const wrapTileX = (x: number) => ((x % WORLD_TILES) + WORLD_TILES) % WORLD_TILES;

/** Block extent in Mercator units: [x0, y0, x1, y1]. */
export function blockMercatorBounds(b: Block): [number, number, number, number] {
  return [b.tx0 / WORLD_TILES, b.ty0 / WORLD_TILES, (b.tx0 + 2) / WORLD_TILES, (b.ty0 + 2) / WORLD_TILES];
}

/** Block extent as [[west, south], [east, north]]. */
export function blockLngLatBounds(b: Block): [[number, number], [number, number]] {
  const [x0, y0, x1, y1] = blockMercatorBounds(b);
  return [
    [lngFromMercatorX(x0), latFromMercatorY(y1)],
    [lngFromMercatorX(x1), latFromMercatorY(y0)],
  ];
}

/**
 * Continuous grid coordinates of a point: pixel i spans [i, i+1), its centre is i + 0.5.
 * The GPU shader and the CPU sampling code both use this convention.
 */
export function toGrid(b: Block, p: LngLat): { x: number; y: number } {
  return {
    x: (mercatorX(p.lng) * WORLD_TILES - b.tx0) * TILE_PX,
    y: (mercatorY(p.lat) * WORLD_TILES - b.ty0) * TILE_PX,
  };
}

export const kmPerPx = (lat: number) =>
  (EARTH_CIRCUMFERENCE_KM * Math.cos((clampLat(lat) * Math.PI) / 180)) / (WORLD_TILES * TILE_PX);

export function distanceKm(a: LngLat, b: LngLat): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLng = (b.lng - a.lng) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLng / 2) ** 2;
  return (2 * EARTH_CIRCUMFERENCE_KM * Math.asin(Math.min(1, Math.sqrt(h)))) / (2 * Math.PI);
}
