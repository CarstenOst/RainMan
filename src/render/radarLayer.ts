import type { CustomLayerInterface, CustomRenderMethodInput, Map as MlMap } from 'maplibre-gl';
import { type Block, blockMercatorBounds, GRID_PX } from '../geo';
import { paletteTexture } from '../radar/palette';

// Grid coordinates follow geo.toGrid: pixel i spans [i, i+1). The advection here is the same
// backward semi-Lagrangian midpoint rule as nowcast/sample.ts, evaluated per screen pixel.
const VERTEX = `#version 300 es
in vec2 a_pos;
uniform mat4 u_matrix;
uniform vec4 u_bounds;
uniform float u_size;
out vec2 v_px;
void main() {
  v_px = (a_pos - u_bounds.xy) / (u_bounds.zw - u_bounds.xy) * u_size;
  gl_Position = u_matrix * vec4(a_pos, 0.0, 1.0);
}`;

const FRAGMENT = `#version 300 es
precision highp float;
in vec2 v_px;
uniform sampler2D u_frameA;
uniform sampler2D u_frameB;
uniform sampler2D u_flow;
uniform sampler2D u_palette;
uniform sampler2D u_coverage;
uniform float u_stepsA;
uniform float u_stepsB;
uniform float u_mix;
uniform float u_size;
uniform vec2 u_flowN;
uniform float u_flowOrigin;
uniform float u_flowStride;
uniform float u_opacity;
out vec4 fragColor;

vec2 flowAt(vec2 p) {
  vec2 g = clamp((p - u_flowOrigin) / u_flowStride, vec2(0.0), u_flowN - 1.0);
  return texture(u_flow, (g + 0.5) / u_flowN).rg;
}

// radar texel (dBZ code, snow) where the air at p was the given number of frame intervals ago
vec2 advected(sampler2D frame, vec2 p, float steps) {
  vec2 mid = p - flowAt(p) * (0.5 * steps);
  vec2 src = p - flowAt(mid) * steps;
  if (src.x < 0.0 || src.y < 0.0 || src.x > u_size || src.y > u_size) return vec2(0.0);
  return texture(frame, src / u_size).rg;
}

void main() {
  vec2 v = advected(u_frameA, v_px, u_stepsA);
  if (u_mix > 0.0) v = mix(v, advected(u_frameB, v_px, u_stepsB), u_mix);
  float x = (v.r * 255.0 + 0.5) / 256.0;
  vec4 c = mix(texture(u_palette, vec2(x, 0.25)), texture(u_palette, vec2(x, 0.75)), v.g);
  float noRadar = texture(u_coverage, v_px / u_size).r;
  c = mix(c, vec4(0.45, 0.45, 0.5, 0.25), noRadar * (1.0 - c.a));
  float a = c.a * u_opacity;
  fragColor = vec4(c.rgb * a, a);
}`;

interface Slot {
  data: ArrayBufferView;
  tex: WebGLTexture | null;
}
interface FlowSlot extends Slot {
  from: number;
  to: number;
  nx: number;
  ny: number;
  origin: number;
  stride: number;
}

const UNIFORMS = [
  'u_matrix', 'u_bounds', 'u_size', 'u_frameA', 'u_frameB', 'u_flow', 'u_palette', 'u_coverage',
  'u_stepsA', 'u_stepsB', 'u_mix', 'u_flowN', 'u_flowOrigin', 'u_flowStride', 'u_opacity',
] as const;

/** MapLibre custom layer that draws observed radar and its extrapolation for any moment. */
export class RadarLayer implements CustomLayerInterface {
  readonly id = 'rainman-radar';
  readonly type = 'custom' as const;
  readonly renderingMode = '2d' as const;
  opacity = 0.85;

  private map: MlMap | null = null;
  private gl: WebGL2RenderingContext | null = null;
  private program: WebGLProgram | null = null;
  private vao: WebGLVertexArrayObject | null = null;
  private vbo: WebGLBuffer | null = null;
  private loc = {} as Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;
  private bounds: [number, number, number, number] | null = null;
  private boundsDirty = true;
  private time = Date.now();
  private readonly palette: Slot = { data: paletteTexture(), tex: null };
  private readonly noCoverage: Slot = { data: new Uint8Array(1), tex: null };
  private readonly still: FlowSlot = { data: new Float32Array(8), tex: null, from: 0, to: 1, nx: 2, ny: 2, origin: 0, stride: 1 };
  private coverage: Slot | null = null;
  private readonly frames = new Map<number, Slot>();
  private readonly flows = new Map<number, FlowSlot>();

  setBlock(block: Block): void {
    this.bounds = blockMercatorBounds(block);
    this.boundsDirty = true;
    for (const slot of [...this.frames.values(), ...this.flows.values(), this.coverage]) this.release(slot);
    this.frames.clear();
    this.flows.clear();
    this.coverage = null;
    this.repaint();
  }

  setFrame(time: number, texels: Uint8Array): void {
    this.release(this.frames.get(time));
    this.frames.set(time, { data: texels, tex: null });
    this.repaint();
  }

  dropFrames(times: number[]): void {
    for (const t of times) {
      this.release(this.frames.get(t));
      this.frames.delete(t);
      this.release(this.flows.get(t));
      this.flows.delete(t);
    }
    this.repaint();
  }

  setFlow(f: Omit<FlowSlot, 'tex'>): void {
    this.release(this.flows.get(f.from));
    this.flows.set(f.from, { ...f, tex: null });
    this.repaint();
  }

  setCoverage(mask: Uint8Array): void {
    this.release(this.coverage);
    this.coverage = { data: mask, tex: null };
    this.repaint();
  }

  setTime(t: number): void {
    this.time = t;
    this.repaint();
  }

  get hasFrames(): boolean {
    return this.frames.size > 0;
  }

  onAdd(map: MlMap, gl: WebGL2RenderingContext): void {
    this.map = map;
    this.gl = gl;
    const program = gl.createProgram()!;
    for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, src);
      gl.compileShader(shader);
      if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(`radar shader: ${gl.getShaderInfoLog(shader)}`);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(`radar program: ${gl.getProgramInfoLog(program)}`);
    this.program = program;
    for (const name of UNIFORMS) this.loc[name] = gl.getUniformLocation(program, name);
    this.vbo = gl.createBuffer();
    this.vao = gl.createVertexArray();
    gl.bindVertexArray(this.vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
    const aPos = gl.getAttribLocation(program, 'a_pos');
    gl.enableVertexAttribArray(aPos);
    gl.vertexAttribPointer(aPos, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    this.boundsDirty = true;
  }

  onRemove(_map: MlMap, gl: WebGL2RenderingContext): void {
    for (const slot of [...this.frames.values(), ...this.flows.values(), this.coverage, this.palette, this.noCoverage, this.still]) {
      this.release(slot);
    }
    gl.deleteProgram(this.program);
    gl.deleteVertexArray(this.vao);
    gl.deleteBuffer(this.vbo);
    this.program = this.vao = this.vbo = null;
    this.gl = null;
    this.map = null;
  }

  render(gl: WebGL2RenderingContext, options: CustomRenderMethodInput): void {
    const sel = this.select();
    if (!this.program || !this.bounds || !sel) return;
    if (this.boundsDirty) {
      const [x0, y0, x1, y1] = this.bounds;
      gl.bindBuffer(gl.ARRAY_BUFFER, this.vbo);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([x0, y0, x1, y0, x0, y1, x1, y1]), gl.STATIC_DRAW);
      this.boundsDirty = false;
    }
    const flow = sel.flow ?? this.still;
    const textures: [WebGLTexture, number][] = [
      [this.upload(sel.a, GRID_PX, GRID_PX, gl.RG8, gl.RG, gl.UNSIGNED_BYTE), 0],
      [this.upload(sel.b ?? sel.a, GRID_PX, GRID_PX, gl.RG8, gl.RG, gl.UNSIGNED_BYTE), 1],
      [this.upload(flow, flow.nx, flow.ny, gl.RG16F, gl.RG, gl.FLOAT), 2],
      [this.upload(this.palette, 256, 2, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE), 3],
      this.coverage
        ? [this.upload(this.coverage, GRID_PX, GRID_PX, gl.R8, gl.RED, gl.UNSIGNED_BYTE), 4]
        : [this.upload(this.noCoverage, 1, 1, gl.R8, gl.RED, gl.UNSIGNED_BYTE), 4],
    ];

    gl.useProgram(this.program);
    gl.bindVertexArray(this.vao);
    const l = this.loc;
    gl.uniformMatrix4fv(l.u_matrix, false, Float32Array.from(options.defaultProjectionData.mainMatrix));
    gl.uniform4fv(l.u_bounds, this.bounds);
    gl.uniform1f(l.u_size, GRID_PX);
    textures.forEach(([tex, unit]) => {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, tex);
    });
    gl.uniform1i(l.u_frameA, 0);
    gl.uniform1i(l.u_frameB, 1);
    gl.uniform1i(l.u_flow, 2);
    gl.uniform1i(l.u_palette, 3);
    gl.uniform1i(l.u_coverage, 4);
    gl.uniform1f(l.u_stepsA, sel.stepsA);
    gl.uniform1f(l.u_stepsB, sel.stepsB);
    gl.uniform1f(l.u_mix, sel.mix);
    gl.uniform2f(l.u_flowN, flow.nx, flow.ny);
    gl.uniform1f(l.u_flowOrigin, flow.origin);
    gl.uniform1f(l.u_flowStride, flow.stride);
    // fade the forecast a little as it gets less certain
    gl.uniform1f(l.u_opacity, this.opacity * (1 - 0.3 * Math.min(1, sel.leadMs / 3_600_000)));
    gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    gl.bindVertexArray(null);
  }

  /** Frames, flow and advection steps for the current time. */
  private select() {
    const times = [...this.frames.keys()].sort((a, b) => a - b);
    if (!times.length) return null;
    const t = this.time;
    const last = times[times.length - 1];
    if (t >= last) {
      const f = times.length > 1 ? this.flows.get(times[times.length - 2]) : undefined;
      const flow = f?.to === last ? f : null;
      const stepsA = flow ? (t - last) / (flow.to - flow.from) : 0;
      return { a: this.frames.get(last)!, b: null, flow, stepsA, stepsB: 0, mix: 0, leadMs: t - last };
    }
    if (t <= times[0]) return { a: this.frames.get(times[0])!, b: null, flow: null, stepsA: 0, stepsB: 0, mix: 0, leadMs: 0 };
    let k = 0;
    while (times[k + 1] <= t) k++;
    const alpha = (t - times[k]) / (times[k + 1] - times[k]);
    const f = this.flows.get(times[k]);
    const flow = f?.to === times[k + 1] ? f : null;
    // motion-compensated cross-fade: frame k carried forward, frame k+1 carried back
    return {
      a: this.frames.get(times[k])!, b: this.frames.get(times[k + 1])!, flow,
      stepsA: alpha, stepsB: alpha - 1, mix: alpha, leadMs: 0,
    };
  }

  /** Upload lazily from inside render(), where MapLibre restores its GL state afterwards. */
  private upload(slot: Slot, w: number, h: number, internal: number, format: number, type: number): WebGLTexture {
    const gl = this.gl!;
    if (slot.tex) return slot.tex;
    const tex = gl.createTexture()!;
    gl.bindTexture(gl.TEXTURE_2D, tex);
    gl.bindBuffer(gl.PIXEL_UNPACK_BUFFER, null);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, slot.data);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    slot.tex = tex;
    return tex;
  }

  private release(slot: Slot | null | undefined): void {
    if (slot?.tex && this.gl) this.gl.deleteTexture(slot.tex);
    if (slot) slot.tex = null;
  }

  private repaint(): void {
    this.map?.triggerRepaint();
  }
}
