/** In-place iterative radix-2 complex FFT for power-of-two sizes (unnormalised in both directions). */
export class FFT {
  readonly n: number;
  private readonly cos: Float64Array;
  private readonly sin: Float64Array;
  private readonly rev: Uint32Array;

  constructor(n: number) {
    const bits = Math.round(Math.log2(n));
    if (2 ** bits !== n) throw new Error(`FFT size must be a power of two, got ${n}`);
    this.n = n;
    this.cos = new Float64Array(n / 2);
    this.sin = new Float64Array(n / 2);
    for (let i = 0; i < n / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / n);
      this.sin[i] = Math.sin((2 * Math.PI * i) / n);
    }
    this.rev = new Uint32Array(n);
    for (let i = 0; i < n; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) r |= ((i >> b) & 1) << (bits - 1 - b);
      this.rev[i] = r;
    }
  }

  /** Transform elements offset + k·stride (k = 0…n-1) of re/im in place. */
  run(re: Float64Array, im: Float64Array, offset: number, stride: number, inverse: boolean): void {
    const { n, cos, sin, rev } = this;
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        const a = offset + i * stride;
        const b = offset + j * stride;
        let t = re[a]; re[a] = re[b]; re[b] = t;
        t = im[a]; im[a] = im[b]; im[b] = t;
      }
    }
    const sign = inverse ? -1 : 1;
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1;
      const step = n / size;
      for (let start = 0; start < n; start += size) {
        for (let k = 0; k < half; k++) {
          const wr = cos[k * step];
          const wi = sign * sin[k * step];
          const a = offset + (start + k) * stride;
          const b = a + half * stride;
          // t = x[b] · e^(∓iθ)
          const tr = re[b] * wr + im[b] * wi;
          const ti = im[b] * wr - re[b] * wi;
          re[b] = re[a] - tr;
          im[b] = im[a] - ti;
          re[a] += tr;
          im[a] += ti;
        }
      }
    }
  }

  /** 2-D transform of an n×n row-major array. */
  run2d(re: Float64Array, im: Float64Array, inverse: boolean): void {
    const { n } = this;
    for (let r = 0; r < n; r++) this.run(re, im, r * n, 1, inverse);
    for (let c = 0; c < n; c++) this.run(re, im, c, n, inverse);
  }
}
