import type { Point, Rgb } from './draw';
import { BACKDROP_FRAGMENT, BACKDROP_VERTEX, CARD_FRAGMENT, CARD_VERTEX } from './shaders';

export type Vec3 = [number, number, number];

/** 落定后的运动方式，编号与着色器里的 place() 对应，后三个数是各自的参数。 */
export const Motion = { still: 0, runway: 1, infinity: 2, coil: 3, sand: 4, kaleidoscope: 5, breathing: 6, drink: 7, sway: 8 } as const;

export interface TileRect {
  x: number;
  y: number;
  width: number;
  height: number;
  color: Rgb;
}

/** 一幕的队形：每张卡片的位置大小、转角与标记、颜色、出发次序。坐标以画面高度的一半为 1。 */
export interface Shape {
  position: Float32Array;
  extra: Float32Array;
  color: Uint8Array;
  delay: Float32Array;
  center: Vec3;
  motion: [kind: number, a: number, b: number, c: number];
  /** 海平面高度，只有读与写一幕有。 */
  sea?: number;
  /** 总结页的色块。 */
  tiles?: TileRect[];
}

export const blankShape = (count: number): Shape => ({
  position: new Float32Array(count * 4), extra: new Float32Array(count * 2), color: new Uint8Array(count * 4), delay: new Float32Array(count),
  center: [0, 0, 0], motion: [Motion.still, 0, 0, 0],
});

export interface Flight {
  duration: number;
  spread: number;
  chaos: number;
}

export interface Stage {
  readonly width: number;
  readonly height: number;
  readonly aspect: number;
  /** 飞行是否已经落定。 */
  readonly landed: boolean;
  readonly shape: Shape | null;
  /** 按天点亮的进度，-1 表示不点亮。 */
  scan: number;
  /** 指针位置；null 表示不在画面上。 */
  pointer: Point | null;
  /** 指针推开卡片的力度。 */
  push: number;
  /** 卡片整体的不透明度。 */
  opacity: number;
  resize: (ratio: number) => void;
  upload: (shape: Shape) => void;
  uploaded: (shape: Shape) => boolean;
  release: (shape: Shape) => void;
  /** 飞向新队形；不传 flight 时直接切过去。 */
  go: (shape: Shape, background: Rgb, flight?: Flight) => void;
  frame: (time: number, delta: number) => void;
  project: (point: Vec3) => Point;
  destroy: () => void;
}

interface Program {
  program: WebGLProgram;
  uniforms: Record<string, WebGLUniformLocation | null>;
}

function buildProgram(gl: WebGL2RenderingContext, vertex: string, fragment: string): Program {
  const program = gl.createProgram();
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader) ?? 'shader failed to compile');
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program) ?? 'program failed to link');
  const uniforms: Program['uniforms'] = {};
  for (let i = 0; i < gl.getProgramParameter(program, gl.ACTIVE_UNIFORMS); i++) {
    const { name } = gl.getActiveUniform(program, i)!;
    uniforms[name.replace('[0]', '')] = gl.getUniformLocation(program, name);
  }
  return { program, uniforms };
}

const blend = (from: Rgb, to: Rgb, ratio: number): Rgb => [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio, from[2] + (to[2] - from[2]) * ratio];
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));

/** 浏览器不支持 WebGL2 时返回 null。dayOf 是每张卡片所在的日子，0 到 1。 */
export function createStage(canvas: HTMLCanvasElement, dayOf: Float32Array): Stage | null {
  const context = canvas.getContext('webgl2', { antialias: false, alpha: false, powerPreference: 'high-performance' });
  if (!context) return null;
  const gl = context;
  const count = dayOf.length;
  const cards = buildProgram(gl, CARD_VERTEX, CARD_FRAGMENT);
  const backdrop = buildProgram(gl, BACKDROP_VERTEX, BACKDROP_FRAGMENT);
  const cardArray = gl.createVertexArray();
  const emptyArray = gl.createVertexArray();
  const buffers = new Map<Shape, WebGLBuffer[]>();

  const createBuffer = (data: Float32Array<ArrayBuffer> | Uint8Array<ArrayBuffer>) => {
    const buffer = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW);
    return buffer;
  };
  const attribute = (location: number, buffer: WebGLBuffer, size: number, type: number = gl.FLOAT, normalized = false) => {
    gl.bindBuffer(gl.ARRAY_BUFFER, buffer);
    gl.enableVertexAttribArray(location);
    gl.vertexAttribPointer(location, size, type, normalized, 0, 0);
  };

  // 每张卡片固定的随机数，决定飞行时的翻滚和飘散方向。
  const seeds = new Float32Array(count * 4);
  let state = 20261226;
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
  for (let i = 0; i < count; i++) seeds.set([random(), random(), random(), dayOf[i]], i * 4);
  gl.bindVertexArray(cardArray);
  attribute(6, createBuffer(seeds), 4);
  gl.enable(gl.BLEND);
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
  gl.depthFunc(gl.LEQUAL);

  let [width, height, aspect] = [1, 1, 1];
  let from: Shape | null = null;
  let to: Shape | null = null;
  let tiles: TileRect[] = [];
  let flight: Flight = { duration: 1, spread: 0, chaos: 0 };
  let progress = 1;
  let [background, backgroundFrom, backgroundTo]: Rgb[] = [[1, 1, 1], [1, 1, 1], [1, 1, 1]];
  let [sea, seaFrom, seaTo, seaLevel] = [0, 0, 0, 0];
  let [wall, wallFrom, wallTo] = [0, 0, 0];
  let pointer: Point = [9, 9];
  let push = 0;
  // 画面静止时不重画，省显卡和电。
  let [idle, drawnOpacity, drawnTime] = [false, 1, -1];

  const stage: Stage = {
    get width() { return width; },
    get height() { return height; },
    get aspect() { return aspect; },
    get landed() { return progress >= 1; },
    get shape() { return to; },
    scan: -1,
    pointer: null,
    push: 0,
    opacity: 1,

    resize(ratio) {
      width = canvas.clientWidth;
      height = canvas.clientHeight;
      aspect = width / height;
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      gl.viewport(0, 0, canvas.width, canvas.height);
      idle = false;
    },

    upload(shape) {
      if (buffers.has(shape)) return;
      buffers.set(shape, [shape.position, shape.extra, shape.color, shape.delay].map((data) => createBuffer(data as Float32Array<ArrayBuffer>)));
    },
    uploaded: (shape) => buffers.has(shape),
    release(shape) {
      buffers.get(shape)?.forEach((buffer) => gl.deleteBuffer(buffer));
      buffers.delete(shape);
    },

    go(shape, color, next) {
      stage.upload(shape);
      from = next && to ? to : shape;
      to = shape;
      flight = next ?? flight;
      progress = next ? 0 : 1;
      backgroundTo = color;
      backgroundFrom = next ? background : color;
      seaTo = shape.sea === undefined ? 0 : 1;
      seaFrom = next ? sea : seaTo;
      seaLevel = shape.sea ?? seaLevel;
      wallTo = shape.tiles ? 1 : 0;
      wallFrom = next ? wall : wallTo;
      tiles = shape.tiles ?? tiles;
      stage.opacity = 1;
      idle = false;
      gl.bindVertexArray(cardArray);
      [from, to].forEach((item, index) => {
        const [position, extra, colors] = buffers.get(item)!;
        attribute(index * 3, position, 4);
        attribute(index * 3 + 1, extra, 2);
        attribute(index * 3 + 2, colors, 4, gl.UNSIGNED_BYTE, true);
      });
      attribute(7, buffers.get(to)![3], 1);
    },

    frame(time, delta) {
      if (!from || !to) return;
      const goal = stage.pointer ? stage.push : 0;
      const settled = Math.abs(goal - push) < 0.002 && (push < 0.002 || !stage.pointer || Math.hypot(stage.pointer[0] - pointer[0], stage.pointer[1] - pointer[1]) < 0.0008);
      const unmoving = time === drawnTime || (to.motion[0] === Motion.still && to.sea === undefined);
      const quiet = progress >= 1 && stage.scan < 0 && settled && unmoving;
      if (quiet && idle && drawnOpacity === stage.opacity) return;
      idle = quiet;
      drawnOpacity = stage.opacity;
      drawnTime = time;

      progress = Math.min(1, progress + delta / flight.duration);
      const eased = clamp01(progress * 1.5);
      const ratio = eased * eased * (3 - 2 * eased);
      background = blend(backgroundFrom, backgroundTo, ratio);
      sea = seaFrom + (seaTo - seaFrom) * ratio;
      wall = wallFrom + (wallTo - wallFrom) * clamp01(wallTo ? (progress - 0.25) / 0.4 : progress * 3);
      if (!stage.pointer || pointer[0] > 5) pointer = stage.pointer ?? [9, 9];
      else {
        const follow = 1 - Math.exp(-delta * 14);
        pointer = [pointer[0] + (stage.pointer[0] - pointer[0]) * follow, pointer[1] + (stage.pointer[1] - pointer[1]) * follow];
      }
      push += (goal - push) * (1 - Math.exp(-delta * 9));
      drawBackdrop(time);
      drawCards(time, from, to);
    },

    project: ([x, y]) => [((x + (to?.center[0] ?? 0)) / aspect / 2 + 0.5) * width, (0.5 - (y + (to?.center[1] ?? 0)) / 2) * height],

    destroy() {
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      buffers.clear();
    },
  };

  function drawBackdrop(time: number) {
    const { program, uniforms } = backdrop;
    const shown = wall > 0.002 ? tiles : [];
    gl.disable(gl.DEPTH_TEST);
    gl.useProgram(program);
    gl.bindVertexArray(emptyArray);
    gl.uniform3fv(uniforms.uBg, background);
    gl.uniform1f(uniforms.uAsp, aspect);
    gl.uniform1f(uniforms.uSea, sea);
    gl.uniform1f(uniforms.uSeaY, seaLevel);
    gl.uniform1f(uniforms.uTm, time);
    gl.uniform1f(uniforms.uWall, wall);
    gl.uniform1f(uniforms.uPxl, 1 / canvas.height);
    gl.uniform1i(uniforms.uN, shown.length);
    if (shown.length) {
      gl.uniform4fv(uniforms.uR, shown.flatMap((tile) => [tile.x, tile.y, tile.width / 2, tile.height / 2]));
      gl.uniform3fv(uniforms.uRC, shown.flatMap((tile) => tile.color));
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  }

  function drawCards(time: number, start: Shape, end: Shape) {
    const { program, uniforms } = cards;
    const landed = progress >= 1;
    gl.clear(gl.DEPTH_BUFFER_BIT);
    gl.enable(gl.DEPTH_TEST);
    gl.useProgram(program);
    gl.bindVertexArray(cardArray);
    gl.uniform1f(uniforms.uT, progress);
    gl.uniform1f(uniforms.uTime, time);
    gl.uniform1f(uniforms.uAspect, aspect);
    gl.uniform1f(uniforms.uSpread, flight.spread);
    gl.uniform1f(uniforms.uChaos, flight.chaos);
    gl.uniform1f(uniforms.uScan, stage.scan);
    gl.uniform1f(uniforms.uPx, canvas.height / 2);
    gl.uniform1f(uniforms.uPush, push);
    gl.uniform1f(uniforms.uFade, stage.opacity);
    gl.uniform2fv(uniforms.uPtr, pointer);
    gl.uniform3fv(uniforms.uCA, start.center);
    gl.uniform3fv(uniforms.uCB, end.center);
    gl.uniform4fv(uniforms.uMA, start.motion);
    gl.uniform4fv(uniforms.uMB, end.motion);
    // ∞ 有上下层，边缘不做半透明，避免层间漏底；光条的半透明尾巴则互不遮挡。
    gl.uniform1f(uniforms.uHard, end.motion[0] === Motion.infinity && landed ? 1 : 0);
    gl.depthMask(!(end.motion[0] === Motion.runway && landed));
    gl.drawArrays(gl.POINTS, 0, count);
    gl.depthMask(true);
  }

  return stage;
}
