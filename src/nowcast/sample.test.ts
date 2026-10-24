import { describe, expect, it } from 'vitest';
import { RATE_LUT } from '../radar/palette';
import type { FlowField } from './flow';
import { advectSource, flowAt, sampleRate } from './sample';
import { neighbourhoodCsi } from './verify';

const uniform = (vx: number, vy: number): FlowField => ({
  nx: 3, ny: 3, origin: 64, stride: 64, vx: new Float32Array(9).fill(vx), vy: new Float32Array(9).fill(vy),
});

describe('sampleRate', () => {
  const codes = new Uint8Array([0, 52, 0, 0]); // 2×2 grid, one pixel at 20 dBZ
  it('returns pixel values at pixel centres and interpolates between them', () => {
    expect(sampleRate(codes, 2, 1.5, 0.5)).toBeCloseTo(RATE_LUT[52], 6);
    expect(sampleRate(codes, 2, 1.0, 0.5)).toBeCloseTo(RATE_LUT[52] / 2, 6);
  });
  it('is NaN outside the grid', () => {
    expect(sampleRate(codes, 2, -0.1, 1)).toBeNaN();
    expect(sampleRate(codes, 2, 1, 2.1)).toBeNaN();
  });
});

describe('advection', () => {
  it('traces back along a uniform flow', () => {
    const out = new Float64Array(2);
    advectSource(uniform(4, -2), 100, 100, 2.5, out);
    expect(out[0]).toBeCloseTo(90, 9);
    expect(out[1]).toBeCloseTo(105, 9);
  });

  it('clamps the flow field at its edges', () => {
    const f = uniform(0, 0);
    f.vx[0] = 10;
    const v = new Float64Array(2);
    flowAt(f, 0, 0, v);
    expect(v[0]).toBe(10);
  });
});

describe('neighbourhoodCsi', () => {
  const w = 20, h = 20;
  const field = (cx: number) => Float32Array.from({ length: w * h }, (_, i) => (Math.abs((i % w) - cx) <= 1 ? 1 : 0));
  it('scores a perfect forecast 1 and a displaced one 0 at pixel level', () => {
    expect(neighbourhoodCsi(field(5), field(5), w, h, 0.5, 0).csi).toBe(1);
    expect(neighbourhoodCsi(field(5), field(12), w, h, 0.5, 0).csi).toBe(0);
  });
  it('forgives small displacements within the neighbourhood', () => {
    // 3-px stripes 2 px apart: 1 of 5 columns overlap; widened by 3 px, 7 of 11 do
    expect(neighbourhoodCsi(field(5), field(7), w, h, 0.5, 0).csi).toBeCloseTo(1 / 5, 9);
    expect(neighbourhoodCsi(field(5), field(7), w, h, 0.5, 3).csi).toBeCloseTo(7 / 11, 9);
  });
});
