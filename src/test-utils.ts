import { rateToDbz } from './radar/palette';

/** Deterministic PRNG (mulberry32) for reproducible synthetic radar fields. */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export interface Blob {
  x: number;
  y: number;
  sigma: number;
  peak: number; // mm/h
}

/** Random rain cells; small sigmas give radar-like texture, large ones a smooth field. */
export function randomBlobs(count: number, size: number, seed = 1, sigma: [number, number] = [4, 12]): Blob[] {
  const r = rng(seed);
  return Array.from({ length: count }, () => ({
    x: r() * size,
    y: r() * size,
    sigma: sigma[0] + r() * (sigma[1] - sigma[0]),
    peak: 0.5 + r() * 8,
  }));
}

/** Radar codes for a field of Gaussian rain cells, optionally displaced by (dx, dy) pixels. */
export function blobCodes(blobs: Blob[], size: number, dx = 0, dy = 0): Uint8Array {
  const rate = new Float32Array(size * size);
  for (const b of blobs) {
    const cx = b.x + dx, cy = b.y + dy, r = 4 * b.sigma;
    for (let y = Math.max(0, Math.floor(cy - r)); y < Math.min(size, Math.ceil(cy + r)); y++) {
      for (let x = Math.max(0, Math.floor(cx - r)); x < Math.min(size, Math.ceil(cx + r)); x++) {
        const d2 = (x + 0.5 - cx) ** 2 + (y + 0.5 - cy) ** 2;
        rate[y * size + x] += b.peak * Math.exp(-d2 / (2 * b.sigma * b.sigma));
      }
    }
  }
  const codes = new Uint8Array(size * size);
  rate.forEach((v, i) => {
    if (v >= 0.15) codes[i] = Math.min(127, Math.max(0, Math.round(rateToDbz(v)) + 32));
  });
  return codes;
}
