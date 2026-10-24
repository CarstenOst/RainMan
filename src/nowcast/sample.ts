import { RATE_LUT } from '../radar/palette';
import type { FlowField } from './flow';

// All coordinates are continuous grid coordinates (pixel i spans [i, i+1)), as in geo.toGrid.

/** Bilinear rain rate (mm/h) at a point; NaN outside the grid. */
export function sampleRate(codes: Uint8Array, size: number, x: number, y: number): number {
  if (!(x >= 0 && y >= 0 && x <= size && y <= size)) return NaN;
  const u = Math.min(Math.max(x - 0.5, 0), size - 1);
  const v = Math.min(Math.max(y - 0.5, 0), size - 1);
  const i = Math.min(Math.floor(u), size - 2);
  const j = Math.min(Math.floor(v), size - 2);
  const fu = u - i, fv = v - j;
  const o = j * size + i;
  const top = RATE_LUT[codes[o]] * (1 - fu) + RATE_LUT[codes[o + 1]] * fu;
  const bottom = RATE_LUT[codes[o + size]] * (1 - fu) + RATE_LUT[codes[o + size + 1]] * fu;
  return top * (1 - fv) + bottom * fv;
}

/** Code of the pixel containing the point, or -1 outside the grid. */
export function nearestCode(codes: Uint8Array, size: number, x: number, y: number): number {
  const i = Math.floor(x), j = Math.floor(y);
  return i >= 0 && j >= 0 && i < size && j < size ? codes[j * size + i] : -1;
}

/** Bilinear flow vector at a point, clamped to the outermost block centres (same as the shader). */
export function flowAt(f: FlowField, x: number, y: number, out: Float64Array): void {
  const gx = Math.min(Math.max((x - f.origin) / f.stride, 0), f.nx - 1);
  const gy = Math.min(Math.max((y - f.origin) / f.stride, 0), f.ny - 1);
  const i = Math.min(Math.floor(gx), f.nx - 2);
  const j = Math.min(Math.floor(gy), f.ny - 2);
  const fx = gx - i, fy = gy - j;
  const k = j * f.nx + i;
  const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
  out[0] = f.vx[k] * w00 + f.vx[k + 1] * w10 + f.vx[k + f.nx] * w01 + f.vx[k + f.nx + 1] * w11;
  out[1] = f.vy[k] * w00 + f.vy[k + 1] * w10 + f.vy[k + f.nx] * w01 + f.vy[k + f.nx + 1] * w11;
}

const tmp = new Float64Array(2);

/**
 * Where the air at (x, y) was `steps` frame intervals earlier: backward semi-Lagrangian, midpoint rule.
 * Negative steps look forward in time (used to interpolate between observed frames).
 */
export function advectSource(f: FlowField | null, x: number, y: number, steps: number, out: Float64Array): void {
  if (!f || steps === 0) {
    out[0] = x;
    out[1] = y;
    return;
  }
  flowAt(f, x, y, tmp);
  const mx = x - tmp[0] * steps * 0.5;
  const my = y - tmp[1] * steps * 0.5;
  flowAt(f, mx, my, tmp);
  out[0] = x - tmp[0] * steps;
  out[1] = y - tmp[1] * steps;
}

/** Rates of a frame advected by `steps` intervals over a window (NaN where the source is outside). */
export function advectWindow(
  codes: Uint8Array, size: number, f: FlowField | null, steps: number,
  x0: number, y0: number, w: number, h: number,
): Float32Array {
  const out = new Float32Array(w * h);
  const src = new Float64Array(2);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      advectSource(f, x0 + i + 0.5, y0 + j + 0.5, steps, src);
      out[j * w + i] = sampleRate(codes, size, src[0], src[1]);
    }
  }
  return out;
}

/** Observed rates over a window. */
export function ratesWindow(codes: Uint8Array, size: number, x0: number, y0: number, w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) out[j * w + i] = RATE_LUT[codes[(y0 + j) * size + x0 + i]];
  }
  return out;
}
