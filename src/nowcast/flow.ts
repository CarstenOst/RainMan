import { RATE_LUT } from '../radar/palette';
import { FFT } from './fft';

/**
 * Motion field on a regular grid of block centres, in full-resolution grid pixels per frame
 * interval. Port of research/nowcast_backtest/backtest.py::local_motion, run at half resolution.
 */
export interface FlowField {
  nx: number;
  ny: number;
  /** Continuous grid coordinate of the first block centre, and the spacing between centres. */
  origin: number;
  stride: number;
  vx: Float32Array;
  vy: Float32Array;
}

const BLOCK = 64; // half-res px (128 full-res)
const STRIDE = 32; // half-res px (64 full-res)
const MAX_SHIFT = 20; // half-res px per frame step: 40 full-res px ≈ 145 km/h at 60°N
const OUTLIER = 7.5; // half-res px a block may deviate from the global shift
const MIN_RAIN_FRACTION = 0.05;
const RAIN_LEVEL = 0.5; // transformed value ≈ 0.16 mm/h

// log1p(4R) compresses the dynamic range so light rain still drives the match.
const TRANSFORM_LUT = RATE_LUT.map((r) => Math.log1p(4 * r));

/** Half-resolution transformed field (2×2 means) that motion is estimated on. */
export function motionField(codes: Uint8Array, size: number): Float32Array {
  const h = size >> 1;
  const out = new Float32Array(h * h);
  for (let y = 0; y < h; y++) {
    const r0 = 2 * y * size;
    const r1 = r0 + size;
    for (let x = 0; x < h; x++) {
      const c = 2 * x;
      out[y * h + x] =
        0.25 * (TRANSFORM_LUT[codes[r0 + c]] + TRANSFORM_LUT[codes[r0 + c + 1]] +
                TRANSFORM_LUT[codes[r1 + c]] + TRANSFORM_LUT[codes[r1 + c + 1]]);
    }
  }
  return out;
}

const hann = (n: number) => {
  const w1 = Float64Array.from({ length: n }, (_, k) => 0.5 - 0.5 * Math.cos((2 * Math.PI * k) / (n - 1)));
  const w = new Float64Array(n * n);
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) w[y * n + x] = w1[y] * w1[x];
  return w;
};

export interface FlowOptions {
  /**
   * Spectral whitening exponent: the cross-power spectrum is divided by |C|^whiten (1 = phase
   * correlation). Whitening amplifies stationary radar artefacts: on real frames (24 Oct 2026)
   * phase correlation collapsed to ~0 motion over the UK and France, so the default is plain.
   */
  whiten: number;
  /**
   * Passes per block, re-centring the second window on the running estimate. A single plain
   * pass under-estimates speed (88% of the true shift on synthetic fields, 5-12% slower on real
   * frames); three passes recover ~99.7%. That costs ~0.005 CSI in backtests, where slow
   * forecasts hedge, but late rain arrival is the costly error for a walk decision.
   */
  iterations: number;
}

export const DEFAULT_FLOW_OPTIONS: FlowOptions = { whiten: 0, iterations: 3 };

/** Cross-correlation shift estimator for n×n windows, with reusable buffers. */
class Correlator {
  private readonly fft: FFT;
  private readonly win: Float64Array;
  private readonly re: Float64Array;
  private readonly im: Float64Array;
  private readonly cre: Float64Array;
  private readonly cim: Float64Array;

  constructor(readonly n: number, readonly maxShift: number) {
    this.fft = new FFT(n);
    this.win = hann(n);
    this.re = new Float64Array(n * n);
    this.im = new Float64Array(n * n);
    this.cre = new Float64Array(n * n);
    this.cim = new Float64Array(n * n);
  }

  /**
   * Displacement [dy, dx] such that b(x) ≈ a(x − d) between the window of `a` at (ax, ay) and the
   * window of `b` at (bx, by), or null if either window is flat.
   */
  shift(
    a: Float32Array, b: Float32Array, rowLen: number,
    ax: number, ay: number, bx: number, by: number, whiten: number,
  ): [number, number] | null {
    const { n, re, im, cre, cim, win, maxShift } = this;
    const count = n * n;
    let ma = 0, mb = 0;
    for (let y = 0; y < n; y++) {
      const oa = (ay + y) * rowLen + ax;
      const ob = (by + y) * rowLen + bx;
      for (let x = 0; x < n; x++) {
        ma += a[oa + x];
        mb += b[ob + x];
      }
    }
    ma /= count;
    mb /= count;
    let va = 0, vb = 0;
    for (let y = 0; y < n; y++) {
      const oa = (ay + y) * rowLen + ax;
      const ob = (by + y) * rowLen + bx;
      for (let x = 0; x < n; x++) {
        const da = a[oa + x] - ma;
        const db = b[ob + x] - mb;
        va += da * da;
        vb += db * db;
        // pack both real windows into one complex FFT: z = a + i·b
        re[y * n + x] = win[y * n + x] * da;
        im[y * n + x] = win[y * n + x] * db;
      }
    }
    if (va / count < 1e-12 || vb / count < 1e-12) return null;

    this.fft.run2d(re, im, false);
    // Unpack A and B from Z using Hermitian symmetry, then C = B · conj(A), optionally whitened.
    for (let ky = 0; ky < n; ky++) {
      const nky = (n - ky) % n;
      for (let kx = 0; kx < n; kx++) {
        const k = ky * n + kx;
        const kn = nky * n + ((n - kx) % n);
        const zr = re[k], zi = im[k], wr = re[kn], wi = im[kn];
        const ar = (zr + wr) / 2, ai = (zi - wi) / 2;
        const br = (zi + wi) / 2, bi = (wr - zr) / 2;
        let cr = br * ar + bi * ai;
        let ci = bi * ar - br * ai;
        if (whiten > 0) {
          const m = (cr * cr + ci * ci) ** (whiten / 2) + 1e-12;
          cr /= m;
          ci /= m;
        }
        cre[k] = cr;
        cim[k] = ci;
      }
    }
    this.fft.run2d(cre, cim, true);

    const at = (dy: number, dx: number) => cre[((dy + n) % n) * n + ((dx + n) % n)];
    let best = -Infinity, py = 0, px = 0;
    for (let dy = -maxShift; dy <= maxShift; dy++) {
      for (let dx = -maxShift; dx <= maxShift; dx++) {
        const v = at(dy, dx);
        if (v > best) {
          best = v;
          py = dy;
          px = dx;
        }
      }
    }
    // sub-pixel parabolic refinement, skipped at the edge of the search window
    const refine = (m: number, c: number, p: number) => {
      const den = m - 2 * c + p;
      return den !== 0 ? (0.5 * (m - p)) / den : 0;
    };
    const fy = Math.abs(py) < maxShift ? refine(at(py - 1, px), best, at(py + 1, px)) : 0;
    const fx = Math.abs(px) < maxShift ? refine(at(py, px - 1), best, at(py, px + 1)) : 0;
    return [py + fy, px + fx];
  }
}

const blockCorrelator = new Correlator(BLOCK, MAX_SHIFT);
let globalCorrelator: Correlator | null = null;

function downsample2(src: Float32Array, size: number): Float32Array {
  const h = size >> 1;
  const out = new Float32Array(h * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < h; x++) {
      const i = 2 * y * size + 2 * x;
      out[y * h + x] = 0.25 * (src[i] + src[i + 1] + src[i + size] + src[i + size + 1]);
    }
  }
  return out;
}

function rainFraction(f: Float32Array, rowLen: number, x0: number, y0: number, n: number): number {
  let wet = 0;
  for (let y = 0; y < n; y++) {
    const o = (y0 + y) * rowLen + x0;
    for (let x = 0; x < n; x++) if (f[o + x] > RAIN_LEVEL) wet++;
  }
  return wet / (n * n);
}

// scipy.ndimage 'reflect' boundary: d c b a | a b c d | d c b a
const reflect = (i: number, n: number) => (i < 0 ? -i - 1 : i >= n ? 2 * n - i - 1 : i);

function median3(src: Float32Array, n: number): Float32Array {
  const out = new Float32Array(n * n);
  const v = new Float64Array(9);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let k = 0;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) v[k++] = src[reflect(y + dy, n) * n + reflect(x + dx, n)];
      }
      v.sort();
      out[y * n + x] = v[4];
    }
  }
  return out;
}

function gaussian(src: Float32Array, n: number, sigma = 1): Float32Array {
  const radius = Math.round(4 * sigma);
  const kernel = Float64Array.from({ length: 2 * radius + 1 }, (_, i) => Math.exp(-((i - radius) ** 2) / (2 * sigma * sigma)));
  const sum = kernel.reduce((s, w) => s + w, 0);
  kernel.forEach((w, i) => (kernel[i] = w / sum));
  const tmp = new Float32Array(n * n);
  const out = new Float32Array(n * n);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += kernel[k + radius] * src[y * n + reflect(x + k, n)];
      tmp[y * n + x] = s;
    }
  }
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      let s = 0;
      for (let k = -radius; k <= radius; k++) s += kernel[k + radius] * tmp[reflect(y + k, n) * n + x];
      out[y * n + x] = s;
    }
  }
  return out;
}

/**
 * Shift of the window at (x0, y0), re-centring b's window on the running estimate between passes
 * so that later passes only measure a small residual. Windows are kept inside the grid.
 */
function refinedShift(
  c: Correlator, a: Float32Array, b: Float32Array, size: number, x0: number, y0: number, opts: FlowOptions,
): [number, number] | null {
  let total: [number, number] = [0, 0];
  for (let pass = 0; pass < opts.iterations; pass++) {
    const oy = Math.max(-y0, Math.min(size - c.n - y0, Math.round(total[0])));
    const ox = Math.max(-x0, Math.min(size - c.n - x0, Math.round(total[1])));
    const d = c.shift(a, b, size, x0, y0, x0 + ox, y0 + oy, opts.whiten);
    if (!d) return pass ? total : null;
    total = [oy + d[0], ox + d[1]];
    if (Math.abs(d[0]) < 0.25 && Math.abs(d[1]) < 0.25) break;
  }
  return total;
}

/** Mean motion over the whole grid, from quarter-resolution fields. Returns half-res px [dy, dx]. */
function globalShift(a: Float32Array, b: Float32Array, size: number, opts: FlowOptions): [number, number] {
  const q = size >> 1;
  if (!globalCorrelator || globalCorrelator.n !== q) globalCorrelator = new Correlator(q, MAX_SHIFT / 2);
  const d = globalCorrelator.shift(downsample2(a, size), downsample2(b, size), q, 0, 0, 0, 0, opts.whiten);
  return d ? [d[0] * 2, d[1] * 2] : [0, 0];
}

/**
 * Estimate motion between two consecutive frames (half-resolution fields from motionField).
 * Blocks without enough rain, or whose match disagrees with the global shift, take the global shift.
 */
export function computeFlow(a: Float32Array, b: Float32Array, size: number, opts = DEFAULT_FLOW_OPTIONS): FlowField {
  const g = globalShift(a, b, size, opts);
  const n = Math.floor((size - BLOCK) / STRIDE) + 1;
  let vy: Float32Array = new Float32Array(n * n);
  let vx: Float32Array = new Float32Array(n * n);
  for (let i = 0; i < n; i++) {
    for (let j = 0; j < n; j++) {
      const x0 = j * STRIDE, y0 = i * STRIDE;
      let d: [number, number] | null = null;
      if (rainFraction(a, size, x0, y0, BLOCK) >= MIN_RAIN_FRACTION && rainFraction(b, size, x0, y0, BLOCK) >= MIN_RAIN_FRACTION) {
        d = refinedShift(blockCorrelator, a, b, size, x0, y0, opts);
        if (d && Math.max(Math.abs(d[0] - g[0]), Math.abs(d[1] - g[1])) >= OUTLIER) d = null;
      }
      vy[i * n + j] = d ? d[0] : g[0];
      vx[i * n + j] = d ? d[1] : g[1];
    }
  }
  vy = gaussian(median3(vy, n), n);
  vx = gaussian(median3(vx, n), n);
  for (let k = 0; k < n * n; k++) {
    vy[k] *= 2; // to full-resolution pixels
    vx[k] *= 2;
  }
  return { nx: n, ny: n, origin: BLOCK, stride: 2 * STRIDE, vx, vy };
}

/** Weighted mean of two flow fields on the same grid (temporal smoothing of consecutive estimates). */
export function blendFlows(older: FlowField, newer: FlowField, newerWeight = 0.5): FlowField {
  const w = newerWeight;
  return {
    ...newer,
    vx: Float32Array.from(newer.vx, (v, k) => w * v + (1 - w) * older.vx[k]),
    vy: Float32Array.from(newer.vy, (v, k) => w * v + (1 - w) * older.vy[k]),
  };
}

/** Interleaved [vx, vy] pairs for a RG float texture. */
export function flowTexels(f: FlowField): Float32Array {
  const out = new Float32Array(f.nx * f.ny * 2);
  for (let k = 0; k < f.nx * f.ny; k++) {
    out[2 * k] = f.vx[k];
    out[2 * k + 1] = f.vy[k];
  }
  return out;
}
