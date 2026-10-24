/** 1 where the mask has a set pixel within `rad` px (square window), computed separably. */
function dilate(mask: Uint8Array, w: number, h: number, rad: number): Uint8Array {
  if (rad <= 0) return mask;
  const tmp = new Uint8Array(w * h);
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, x - rad); k <= Math.min(w - 1, x + rad) && !v; k++) v = mask[y * w + k];
      tmp[y * w + x] = v;
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let v = 0;
      for (let k = Math.max(0, y - rad); k <= Math.min(h - 1, y + rad) && !v; k++) v = tmp[k * w + x];
      out[y * w + x] = v;
    }
  }
  return out;
}

export interface Csi {
  csi: number;
  /** Pixels where rain was observed (after neighbourhood widening); small numbers make the score noisy. */
  observed: number;
}

/**
 * Critical success index of a forecast against observations for "rain ≥ thr within rad px".
 * Forecast pixels that are NaN (no upstream data) are excluded, as is a border of `border` px.
 */
export function neighbourhoodCsi(
  forecast: Float32Array, observed: Float32Array, w: number, h: number,
  thr: number, rad: number, border = 0,
): Csi {
  const f = new Uint8Array(w * h);
  const o = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) {
    f[i] = forecast[i] >= thr ? 1 : 0;
    o[i] = observed[i] >= thr ? 1 : 0;
  }
  const fd = dilate(f, w, h, rad);
  const od = dilate(o, w, h, rad);
  let hits = 0, misses = 0, falseAlarms = 0;
  for (let y = border; y < h - border; y++) {
    for (let x = border; x < w - border; x++) {
      const i = y * w + x;
      if (Number.isNaN(forecast[i])) continue;
      if (fd[i] && od[i]) hits++;
      else if (od[i]) misses++;
      else if (fd[i]) falseAlarms++;
    }
  }
  const total = hits + misses + falseAlarms;
  return { csi: total ? hits / total : NaN, observed: hits + misses };
}
