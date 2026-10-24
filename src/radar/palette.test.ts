import { describe, expect, it } from 'vitest';
import {
  codeDbz, codesToTexels, dbzToRate, isSnowCode, paletteTexture, rateToDbz, rgbaToCode, SNOW_BIT,
} from './palette';
import { RAIN_COLORS, SNOW_COLORS } from './rainviewerColors';

const unpack = (rgba: number) => [rgba >>> 24, (rgba >>> 16) & 0xff, (rgba >>> 8) & 0xff, rgba & 0xff] as const;

describe('RainViewer palette decoding', () => {
  it('decodes every rain colour from -10 to 64 dBZ to its exact value', () => {
    for (let dbz = -10; dbz <= 64; dbz++) {
      const code = rgbaToCode(...unpack(RAIN_COLORS[dbz + 32]));
      expect(codeDbz(code)).toBe(dbz);
      expect(isSnowCode(code)).toBe(false);
    }
  });

  it('decodes snow colours with the snow bit set', () => {
    for (let dbz = -9; dbz <= 64; dbz++) {
      const code = rgbaToCode(...unpack(SNOW_COLORS[dbz + 32]));
      expect(code & SNOW_BIT).toBe(SNOW_BIT);
      expect(codeDbz(code)).toBe(dbz);
    }
  });

  it('treats transparent and unknown colours as no echo', () => {
    expect(rgbaToCode(0, 0, 0, 0)).toBe(0);
    expect(rgbaToCode(1, 2, 3, 255)).toBe(0);
  });
});

describe('Z-R conversion', () => {
  it('matches Marshall–Palmer reference values', () => {
    expect(dbzToRate(20)).toBeCloseTo(0.648, 2);
    expect(dbzToRate(30)).toBeCloseTo(2.73, 2);
    expect(dbzToRate(40)).toBeCloseTo(11.53, 1);
    expect(dbzToRate(9)).toBe(0);
  });

  it('round-trips through rateToDbz for rain and snow', () => {
    for (const rate of [0.2, 1, 5, 30]) {
      expect(dbzToRate(rateToDbz(rate))).toBeCloseTo(rate, 6);
      expect(dbzToRate(rateToDbz(rate, true), true)).toBeCloseTo(rate, 6);
    }
  });
});

describe('GPU encoding', () => {
  it('packs dBZ and snow into two bytes per pixel', () => {
    const t = codesToTexels(new Uint8Array([0, 52, 52 | SNOW_BIT]));
    expect([...t]).toEqual([0, 0, 104, 0, 104, 255]);
  });

  it('builds a palette that is transparent for weak echoes and opaque for heavy rain', () => {
    const p = paletteTexture();
    expect(p.length).toBe(256 * 2 * 4);
    const alphaAt = (row: number, dbz: number) => p[(row * 256 + (dbz + 32) * 2) * 4 + 3];
    expect(alphaAt(0, 5)).toBe(0);
    expect(alphaAt(0, 30)).toBeGreaterThan(200);
    expect(alphaAt(1, 30)).toBeGreaterThan(200);
  });
});
