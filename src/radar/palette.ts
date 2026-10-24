import { RAIN_COLORS, SNOW_COLORS } from './rainviewerColors';

/**
 * A radar pixel is stored as one byte: bits 0-6 = dBZ + 32 (0 = no echo), bit 7 = snow.
 * This is the same layout as RainViewer's/Rainbow's "dbz_u8" format.
 */
export const SNOW_BIT = 0x80;

/** Echoes weaker than this are mostly clutter or precipitation that never reaches the ground. */
export const MIN_PRECIP_DBZ = 10;

export const codeDbz = (code: number): number => (code & 0x7f) - 32;
export const isSnowCode = (code: number): boolean => (code & SNOW_BIT) !== 0;

const RGBA_TO_CODE = new Map<number, number>();
// Universal Blue gives every dBZ from -10 to 64 its own colour, and rain and snow never share one;
// for the few saturated duplicates (>= 65 dBZ) the lowest value wins.
for (const [colors, flag] of [[RAIN_COLORS, 0], [SNOW_COLORS, SNOW_BIT]] as const) {
  colors.forEach((rgba, i) => {
    if ((rgba & 0xff) !== 0 && !RGBA_TO_CODE.has(rgba)) RGBA_TO_CODE.set(rgba, i | flag);
  });
}

/** Map an unsmoothed RainViewer tile pixel back to its radar code (0 for transparent/unknown). */
export function rgbaToCode(r: number, g: number, b: number, a: number): number {
  if (a === 0) return 0;
  return RGBA_TO_CODE.get(((r << 24) | (g << 16) | (b << 8) | a) >>> 0) ?? 0;
}

/** Precipitation rate in mm/h (liquid equivalent): rain Z = 200·R^1.6 (Marshall–Palmer), snow Z = 2000·S². */
export function dbzToRate(dbz: number, snow = false): number {
  if (dbz < MIN_PRECIP_DBZ) return 0;
  const z = 10 ** (dbz / 10);
  return snow ? Math.sqrt(z / 2000) : (z / 200) ** (1 / 1.6);
}

/** Inverse of dbzToRate, used to colour rates with the radar palette. */
export function rateToDbz(rate: number, snow = false): number {
  if (!(rate > 0)) return -32;
  return 10 * Math.log10(snow ? 2000 * rate * rate : 200 * rate ** 1.6);
}

export const RATE_LUT = new Float32Array(256);
for (let c = 0; c < 256; c++) RATE_LUT[c] = dbzToRate(codeDbz(c), isSnowCode(c));

/** GPU texel for a code: R = (dBZ + 32) · 2 so the full range fits a byte, G = snow mask. */
export function codesToTexels(codes: Uint8Array): Uint8Array {
  const out = new Uint8Array(codes.length * 2);
  for (let i = 0; i < codes.length; i++) {
    const c = codes[i];
    out[2 * i] = (c & 0x7f) * 2;
    out[2 * i + 1] = c & SNOW_BIT ? 255 : 0;
  }
  return out;
}

type Stop = [dbz: number, r: number, g: number, b: number, a: number];

// Display palettes by dBZ. Approximate rain rates: 12 dBZ ≈ 0.2 mm/h, 23 ≈ 1, 30 ≈ 2.7, 42 ≈ 15.
// Echoes below the default dry threshold (0.2 mm/h) fade out so haze doesn't read as rain.
const RAIN_STOPS: Stop[] = [
  [10, 120, 190, 255, 0],
  [13, 120, 190, 255, 0.4],
  [18, 80, 160, 250, 0.62],
  [23, 40, 120, 235, 0.78],
  [30, 25, 70, 200, 0.85],
  [36, 90, 40, 190, 0.9],
  [42, 190, 40, 160, 0.92],
  [48, 235, 70, 70, 0.95],
  [55, 255, 170, 40, 1],
];
const SNOW_STOPS: Stop[] = [
  [10, 235, 240, 255, 0],
  [13, 235, 240, 255, 0.45],
  [20, 210, 220, 255, 0.7],
  [30, 170, 160, 255, 0.85],
  [40, 200, 120, 255, 0.95],
];

function interpolate(stops: Stop[], dbz: number): [number, number, number, number] {
  if (dbz <= stops[0][0]) return [stops[0][1], stops[0][2], stops[0][3], 0];
  for (let i = 1; i < stops.length; i++) {
    const [d1, ...c1] = stops[i];
    if (dbz <= d1) {
      const [d0, ...c0] = stops[i - 1];
      const f = (dbz - d0) / (d1 - d0);
      return [0, 1, 2, 3].map((k) => c0[k] + (c1[k] - c0[k]) * f) as [number, number, number, number];
    }
  }
  const last = stops[stops.length - 1];
  return [last[1], last[2], last[3], last[4]];
}

/** 256×2 RGBA texture (row 0 rain, row 1 snow) indexed by the R texel value from codesToTexels. */
export function paletteTexture(): Uint8Array {
  const out = new Uint8Array(256 * 2 * 4);
  for (let i = 0; i < 256; i++) {
    const dbz = i / 2 - 32;
    for (const [row, stops] of [[0, RAIN_STOPS], [1, SNOW_STOPS]] as const) {
      const [r, g, b, a] = interpolate(stops, dbz);
      out.set([r, g, b, Math.round(a * 255)], (row * 256 + i) * 4);
    }
  }
  return out;
}

/** CSS colour for a rain rate, matching the map palette (alpha floored so light rain stays visible). */
export function rateColor(rate: number, snow = false, minAlpha = 0.55): string {
  const [r, g, b, a] = interpolate(snow ? SNOW_STOPS : RAIN_STOPS, rateToDbz(rate, snow));
  return `rgba(${r | 0},${g | 0},${b | 0},${Math.max(a, minAlpha).toFixed(2)})`;
}
