import { convertIndexedToRgb, decode } from 'fast-png';

export interface RgbaImage {
  width: number;
  height: number;
  data: Uint8Array; // 4 bytes per pixel, straight (non-premultiplied) alpha
}

/**
 * Decode PNG bytes to exact RGBA values. Going through a canvas instead would premultiply alpha
 * (and possibly colour-manage), shifting the semi-transparent light-rain colours off the palette.
 */
export function decodePngToRgba(bytes: ArrayBuffer | Uint8Array): RgbaImage {
  const png = decode(bytes);
  const { width, height } = png;
  const n = width * height;
  if (!png.palette && png.depth === 8 && png.channels === 4) {
    return { width, height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, n * 4) };
  }
  const src: ArrayLike<number> = png.palette ? convertIndexedToRgb(png) : png.data;
  const channels = png.palette ? src.length / n : png.channels;
  const shift = !png.palette && png.depth === 16 ? 8 : 0;
  const out = new Uint8Array(n * 4);
  for (let i = 0, s = 0; i < n; i++, s += channels) {
    const d = i * 4;
    if (channels >= 3) {
      out[d] = src[s] >> shift;
      out[d + 1] = src[s + 1] >> shift;
      out[d + 2] = src[s + 2] >> shift;
      out[d + 3] = channels === 4 ? src[s + 3] >> shift : 255;
    } else {
      out[d] = out[d + 1] = out[d + 2] = src[s] >> shift;
      out[d + 3] = channels === 2 ? src[s + 1] >> shift : 255;
    }
  }
  return { width, height, data: out };
}
