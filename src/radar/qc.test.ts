import { describe, expect, it } from 'vitest';
import { SNOW_BIT } from './palette';
import { despeckle } from './qc';

const size = 8;
const grid = (fill: number) => new Uint8Array(size * size).fill(fill);
const at = (x: number, y: number) => y * size + x;

describe('despeckle', () => {
  it('removes an isolated strong pixel', () => {
    const g = grid(0);
    g[at(4, 4)] = 80; // 48 dBZ out of nowhere
    expect(despeckle(g, size)[at(4, 4)]).toBe(0);
  });

  it('lowers a spike inside weak rain to the surrounding level', () => {
    const g = grid(47); // 15 dBZ drizzle
    g[at(3, 3)] = 85;
    expect(despeckle(g, size)[at(3, 3)]).toBe(47);
  });

  it('keeps rain cells and the edges of rain areas', () => {
    const g = grid(0);
    for (let y = 2; y <= 4; y++) for (let x = 2; x <= 4; x++) g[at(x, y)] = 70;
    expect([...despeckle(g, size)]).toEqual([...g]);
  });

  it('keeps the snow flag of a corrected pixel', () => {
    const g = grid(45 | SNOW_BIT);
    g[at(5, 5)] = 90 | SNOW_BIT;
    expect(despeckle(g, size)[at(5, 5)]).toBe(45 | SNOW_BIT);
  });
});
