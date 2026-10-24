/**
 * Backtest on real RainViewer frames, mirroring research/nowcast_backtest/backtest.py.
 * Opt-in: python3 research/nowcast_backtest/fetch_frames.py <dir> && RAINMAN_FRAMES=<dir> npm test
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { GRID_PX, TILE_PX } from '../geo';
import { rgbaToCode } from '../radar/palette';
import { decodePngToRgba } from '../radar/png';
import { despeckle } from '../radar/qc';
import { blendFlows, computeFlow, DEFAULT_FLOW_OPTIONS, type FlowOptions, motionField } from './flow';
import { advectWindow, ratesWindow } from './sample';
import { neighbourhoodCsi } from './verify';

const DIR = process.env.RAINMAN_FRAMES;
const LEADS = [1, 2, 3, 4, 6];

function loadFrames(dir: string): Uint8Array[] {
  const meta = JSON.parse(readFileSync(join(dir, 'meta.json'), 'utf8')) as { tx0: number; ty0: number; times: number[] };
  return meta.times.map((t) => {
    const codes = new Uint8Array(GRID_PX * GRID_PX);
    for (const [dx, dy] of [[0, 0], [1, 0], [0, 1], [1, 1]]) {
      const img = decodePngToRgba(readFileSync(join(dir, `${t}_${meta.tx0 + dx}_${meta.ty0 + dy}.png`)));
      for (let y = 0; y < TILE_PX; y++) {
        for (let x = 0; x < TILE_PX; x++) {
          const s = (y * TILE_PX + x) * 4;
          const d = img.data;
          codes[(dy * TILE_PX + y) * GRID_PX + dx * TILE_PX + x] = rgbaToCode(d[s], d[s + 1], d[s + 2], d[s + 3]);
        }
      }
    }
    return process.env.RAINMAN_RAW ? codes : despeckle(codes, GRID_PX);
  });
}

function backtest(frames: Uint8Array[], opts: FlowOptions | null, smooth = false) {
  const fields = frames.map((c) => motionField(c, GRID_PX));
  const scores = LEADS.map(() => [] as number[]);
  for (let i = smooth ? 2 : 1; i < frames.length; i++) {
    let flow = opts ? computeFlow(fields[i - 1], fields[i], GRID_PX / 2, opts) : null;
    if (flow && smooth) flow = blendFlows(computeFlow(fields[i - 2], fields[i - 1], GRID_PX / 2, opts!), flow);
    LEADS.forEach((k, li) => {
      if (i + k >= frames.length) return;
      const fc = advectWindow(frames[i], GRID_PX, flow, k, 0, 0, GRID_PX, GRID_PX);
      const obs = ratesWindow(frames[i + k], GRID_PX, 0, 0, GRID_PX, GRID_PX);
      scores[li].push(neighbourhoodCsi(fc, obs, GRID_PX, GRID_PX, 0.2, 3, 60).csi);
    });
  }
  return scores.map((s) => s.reduce((a, b) => a + b, 0) / s.length);
}

describe.skipIf(!DIR || !existsSync(join(DIR, 'meta.json')))('backtest on saved RainViewer frames', () => {
  // in near-stationary weather extrapolation and persistence converge, so only lead 10 must win
  it('beats persistence at 10 minutes and is no worse up to 30', () => {
    const frames = loadFrames(DIR!);
    const fmt = (xs: number[]) => xs.map((x) => x.toFixed(3).padStart(7)).join('');
    const persistence = backtest(frames, null);
    console.log(`CSI 'rain >= 0.2 mm/h within 3 px'   lead ${LEADS.map((k) => `${k * 10}`.padStart(7)).join('')}`);
    console.log(`persistence                         ${fmt(persistence)}`);
    const variants: [string, FlowOptions, boolean][] = process.env.RAINMAN_SWEEP
      ? [[`plain`, { whiten: 0, iterations: 1 }, false], [`plain, 2-pair mean`, { whiten: 0, iterations: 1 }, true],
         [`whiten 0.5`, { whiten: 0.5, iterations: 1 }, false], [`whiten 0.5 x3`, { whiten: 0.5, iterations: 3 }, false],
         [`phase`, { whiten: 1, iterations: 1 }, false], [`phase, 2-pair mean`, { whiten: 1, iterations: 1 }, true]]
      : [['default', DEFAULT_FLOW_OPTIONS, false]];
    for (const [name, opts, smooth] of variants) {
      const local = backtest(frames, opts, smooth);
      console.log(`${name.padEnd(36)}${fmt(local)}`);
      if (name === 'default') {
        expect(local[0]).toBeGreaterThan(persistence[0]);
        for (let li = 1; li < 3; li++) expect(local[li]).toBeGreaterThan(persistence[li] - 0.01);
      }
    }
  }, 600_000);
});
