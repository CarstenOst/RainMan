import { describe, expect, it } from 'vitest';
import { rng } from '../test-utils';
import { FFT } from './fft';

function naiveDft(re: number[], im: number[]): [number[], number[]] {
  const n = re.length;
  const outRe = new Array(n).fill(0);
  const outIm = new Array(n).fill(0);
  for (let k = 0; k < n; k++) {
    for (let t = 0; t < n; t++) {
      const a = (-2 * Math.PI * k * t) / n;
      outRe[k] += re[t] * Math.cos(a) - im[t] * Math.sin(a);
      outIm[k] += re[t] * Math.sin(a) + im[t] * Math.cos(a);
    }
  }
  return [outRe, outIm];
}

describe('FFT', () => {
  it('matches a naive DFT', () => {
    const r = rng(7);
    const re = Array.from({ length: 32 }, r);
    const im = Array.from({ length: 32 }, r);
    const [er, ei] = naiveDft(re, im);
    const fr = Float64Array.from(re);
    const fi = Float64Array.from(im);
    new FFT(32).run(fr, fi, 0, 1, false);
    for (let k = 0; k < 32; k++) {
      expect(fr[k]).toBeCloseTo(er[k], 9);
      expect(fi[k]).toBeCloseTo(ei[k], 9);
    }
  });

  it('inverts in 2-D up to the factor n²', () => {
    const r = rng(3);
    const n = 16;
    const re = Float64Array.from({ length: n * n }, r);
    const im = new Float64Array(n * n);
    const copy = Float64Array.from(re);
    const fft = new FFT(n);
    fft.run2d(re, im, false);
    fft.run2d(re, im, true);
    for (let i = 0; i < n * n; i++) {
      expect(re[i] / (n * n)).toBeCloseTo(copy[i], 9);
      expect(im[i] / (n * n)).toBeCloseTo(0, 9);
    }
  });

  it('rejects sizes that are not powers of two', () => {
    expect(() => new FFT(48)).toThrow();
  });
});
