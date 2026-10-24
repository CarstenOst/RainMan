import { SNOW_BIT } from './palette';

const SIMILAR_DB = 10;
const MIN_SIMILAR = 3;

/**
 * Remove isolated spikes (sea clutter, ships, wind turbines): a pixel with fewer than three of
 * its eight neighbours within 10 dB of it takes the median of its 3×3 window. Rain cells are
 * several pixels wide at ~0.6 km/px, so they keep enough similar neighbours to survive.
 */
export function despeckle(codes: Uint8Array, size: number): Uint8Array {
  const out = codes.slice();
  const window = new Uint8Array(9);
  for (let y = 1; y < size - 1; y++) {
    for (let x = 1; x < size - 1; x++) {
      const i = y * size + x;
      const c = codes[i];
      if (c === 0) continue;
      const level = c & 0x7f;
      let k = 0;
      let similar = 0;
      for (let dy = -size; dy <= size; dy += size) {
        for (let dx = -1; dx <= 1; dx++) {
          const n = codes[i + dy + dx] & 0x7f;
          window[k++] = n;
          if (n >= level - SIMILAR_DB) similar++; // counts the pixel itself too
        }
      }
      if (similar - 1 >= MIN_SIMILAR) continue;
      window.sort();
      out[i] = window[4] === 0 ? 0 : window[4] | (c & SNOW_BIT);
    }
  }
  return out;
}
