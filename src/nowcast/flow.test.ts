import { describe, expect, it } from 'vitest';
import { GRID_PX } from '../geo';
import { blobCodes, randomBlobs } from '../test-utils';
import { computeFlow, motionField } from './flow';
import { flowAt } from './sample';

const half = GRID_PX / 2;
const textured = randomBlobs(1500, GRID_PX, 42);
const before = motionField(blobCodes(textured, GRID_PX), GRID_PX);

function errors(flow: ReturnType<typeof computeFlow>, dx: number, dy: number) {
  return Array.from(flow.vx, (vx, k) => Math.max(Math.abs(vx - dx), Math.abs(flow.vy[k] - dy))).sort((a, b) => a - b);
}
const maxError = (flow: ReturnType<typeof computeFlow>, dx: number, dy: number) => errors(flow, dx, dy).at(-1)!;
const mean = (a: Float32Array) => a.reduce((s, v) => s + v, 0) / a.length;

describe('computeFlow', () => {
  it('recovers a uniform displacement of a textured rain field without speed bias', () => {
    const [dx, dy] = [7.4, -11.6];
    const flow = computeFlow(before, motionField(blobCodes(textured, GRID_PX, dx, dy), GRID_PX), half);
    expect(flow.nx).toBe(15);
    expect(Math.abs(mean(flow.vx) - dx)).toBeLessThan(0.15);
    expect(Math.abs(mean(flow.vy) - dy)).toBeLessThan(0.15);
    const err = errors(flow, dx, dy);
    expect(err[Math.floor(err.length / 2)]).toBeLessThan(0.3);
    expect(err.at(-1)).toBeLessThan(1); // edge blocks cannot re-centre past the grid border
  });

  it('under-estimates speed with a single plain pass (why the default re-centres)', () => {
    const [dx, dy] = [7.4, -11.6];
    const flow = computeFlow(before, motionField(blobCodes(textured, GRID_PX, dx, dy), GRID_PX), half, { whiten: 0, iterations: 1 });
    expect(Math.abs(mean(flow.vx))).toBeLessThan(0.95 * dx);
  });

  it('recovers motion of a very smooth field with phase correlation', () => {
    const smooth = randomBlobs(90, GRID_PX, 7, [12, 42]);
    const [dx, dy] = [20, 6];
    const a = motionField(blobCodes(smooth, GRID_PX), GRID_PX);
    const b = motionField(blobCodes(smooth, GRID_PX, dx, dy), GRID_PX);
    expect(maxError(computeFlow(a, b, half, { whiten: 1, iterations: 1 }), dx, dy)).toBeLessThan(0.5);
  });

  it('finds no motion between identical frames', () => {
    expect(maxError(computeFlow(before, before, half), 0, 0)).toBeLessThan(0.05);
  });

  it('returns zero motion for a dry grid', () => {
    const dry = new Float32Array(half * half);
    const flow = computeFlow(dry, dry, half);
    expect(flow.vx.every((v) => v === 0) && flow.vy.every((v) => v === 0)).toBe(true);
  });

  it('follows motion that differs between the west and east halves', () => {
    // west half moves east, east half moves south
    const west = textured.filter((b) => b.x < GRID_PX / 2);
    const east = textured.filter((b) => b.x >= GRID_PX / 2);
    const a = blobCodes(textured, GRID_PX);
    const b = blobCodes([...west.map((p) => ({ ...p, x: p.x + 8 })), ...east.map((p) => ({ ...p, y: p.y + 8 }))], GRID_PX);
    const flow = computeFlow(motionField(a, GRID_PX), motionField(b, GRID_PX), half);
    const v = new Float64Array(2);
    flowAt(flow, 150, 512, v);
    expect(v[0]).toBeGreaterThan(6);
    expect(Math.abs(v[1])).toBeLessThan(2);
    flowAt(flow, 874, 512, v);
    expect(v[1]).toBeGreaterThan(6);
    expect(Math.abs(v[0])).toBeLessThan(2);
  });
});
