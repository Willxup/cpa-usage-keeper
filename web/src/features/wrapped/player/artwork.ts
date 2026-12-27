// 主画面和总结小图共用的图形：贴纸排布、硬币堆放、奶茶、冰山、时段配色。
import type { Review, ReviewClient } from '../review';
import { clamp, css, disc, hash, mix, roundRect, WHITE, type Context, type Point, type Rgb } from './draw';

export interface Placed {
  x: number;
  y: number;
  radius: number;
}

export interface Bounds {
  left: number;
  right: number;
  bottom: number;
  top: number;
}

export const boundsOf = (items: ReadonlyArray<{ x: number; y: number }>, half: (index: number) => number): Bounds => ({
  left: Math.min(...items.map(({ x }, index) => x - half(index))),
  right: Math.max(...items.map(({ x }, index) => x + half(index))),
  bottom: Math.min(...items.map(({ y }, index) => y - half(index))),
  top: Math.max(...items.map(({ y }, index) => y + half(index))),
});

export interface Sticker {
  client: ReviewClient;
  color: string;
  x: number;
  y: number;
  size: number;
  tilt: number;
}

const STICKER_COLORS = ['#14172a', '#2563eb', '#db2777', '#0ea5a4', '#8b5cf6', '#fb5a5a'];
const STICKER_TILTS = [-0.105, 0.16, -0.12, 0.2, -0.22, 0.13];
const STICKER_DIRECTIONS = [0, 0.62, -0.42, 1.62, -1.32, 2.5];

/** 贴纸从大到小排，各自沿固定方向向外挪，直到只压住最大那张的一点边。 */
export function placeStickers(clients: readonly ReviewClient[]): { stickers: Sticker[]; bounds: Bounds } {
  const total = clients.reduce((sum, { requests }) => sum + requests, 0);
  const stickers: Sticker[] = [];
  clients.forEach((client, index) => {
    const size = Math.max(0.2, Math.sqrt(client.requests / total));
    const sticker = { client, size, tilt: STICKER_TILTS[index], color: STICKER_COLORS[index], x: 0, y: 0 };
    let best = Infinity;
    for (let turn = 0; index > 0 && turn < 40; turn++) {
      const angle = STICKER_DIRECTIONS[index] + (turn % 2 ? 1 : -1) * Math.ceil(turn / 2) * 0.16;
      for (let distance = 0.2; distance < 1.6; distance += 0.02) {
        const [x, y] = [Math.cos(angle) * distance, Math.sin(angle) * distance];
        const clear = stickers.every((other, order) => Math.max(Math.abs(x - other.x), Math.abs(y - other.y)) > (other.size + size) / 2 * (order ? 1.04 : 0.93));
        if (!clear) continue;
        const cost = distance + Math.abs(y) * 0.5 + turn * 0.012 + (x < 0 ? 0.6 : 0);
        if (cost < best) {
          best = cost;
          Object.assign(sticker, { x, y });
        }
        break;
      }
    }
    stickers.push(sticker);
  });
  return { stickers, bounds: boundsOf(stickers, (index) => stickers[index].size * 0.56) };
}

/** 圆形紧密堆放：每个都贴着已放好的两个。flatness 越大排得越扁。 */
export function packCircles(radii: readonly number[], flatness: number): Placed[] {
  const placed: Placed[] = [];
  radii.forEach((radius, index) => {
    if (index < 2) {
      placed.push({ x: index ? placed[0].radius + radius : 0, y: 0, radius });
      return;
    }
    const weight = placed.reduce((sum, item) => sum + item.radius ** 2, 0);
    const centerX = placed.reduce((sum, item) => sum + item.x * item.radius ** 2, 0) / weight;
    const centerY = placed.reduce((sum, item) => sum + item.y * item.radius ** 2, 0) / weight;
    let best = { cost: Infinity, x: 0, y: 0 };
    placed.forEach((first, order) => placed.slice(order + 1).forEach((second) => {
      const distance = Math.hypot(second.x - first.x, second.y - first.y);
      const [reachFirst, reachSecond] = [first.radius + radius, second.radius + radius];
      if (!distance || distance > reachFirst + reachSecond) return;
      const along = (reachFirst ** 2 - reachSecond ** 2 + distance ** 2) / (2 * distance);
      const across = Math.sqrt(Math.max(0, reachFirst ** 2 - along ** 2));
      const [unitX, unitY] = [(second.x - first.x) / distance, (second.y - first.y) / distance];
      for (const side of [1, -1]) {
        const x = first.x + unitX * along - unitY * across * side;
        const y = first.y + unitY * along + unitX * across * side;
        if (!placed.every((item) => Math.hypot(item.x - x, item.y - y) >= item.radius + radius - 1e-6)) continue;
        const cost = Math.hypot(x - centerX, (y - centerY) * flatness) + radius * 0.3;
        if (cost < best.cost) best = { cost, x, y };
      }
    }));
    placed.push({ x: best.x, y: best.y, radius });
  });
  return placed;
}

/** 万花筒的片数：一片是新内容，其余是它的倒影，由缓存命中率换算。 */
export const mirrorCount = ({ cacheHit }: Review) => clamp(Math.round(1 / (1 - Math.min(0.99, cacheHit))), 3, 30);

const HOUR_STOPS: ReadonlyArray<[hour: number, color: Rgb]> = [
  [0, [104, 118, 245]], [4, [86, 98, 220]], [7, [255, 143, 163]], [11, [255, 212, 74]], [15, [255, 212, 74]], [18, [251, 90, 90]], [21, [190, 110, 230]], [24, [104, 118, 245]],
];
export function hourColor(hour: number): Rgb {
  const next = Math.max(1, HOUR_STOPS.findIndex(([stop]) => hour <= stop));
  const [[start, from], [end, to]] = [HOUR_STOPS[next - 1], HOUR_STOPS[next]];
  return mix(from, to, (hour - start) / (end - start));
}

// —— 冰山：水上水下是同一块冰。[横, 纵, 凸出]，水线为 0，最深处为 -1 ——
type IcePoint = readonly [x: number, y: number, rise: number];
export const ICE_PEAK = 0.47;
const ICE_POINTS: readonly IcePoint[] = [
  [-0.66, 0, 0.02], [-0.55, 0.1, 0.03], [-0.4, 0.14, 0.07], [-0.27, 0.31, 0.05], [-0.12, ICE_PEAK, 0.06], [0.02, 0.33, 0.07], [0.12, 0.19, 0.12], [0.27, 0.29, 0.04], [0.41, 0.12, 0.07], [0.63, 0, 0.02],
  [-0.31, 0.12, 0.24], [-0.06, 0.18, 0.3], [0.25, 0.11, 0.22], [-0.36, 0, 0.3], [0, 0, 0.4], [0.35, 0, 0.28],
  [-0.86, -0.12, 0.03], [-0.98, -0.3, 0], [-0.84, -0.49, 0.03], [-0.66, -0.6, 0], [-0.44, -0.86, 0.02], [-0.16, -1, 0], [0.1, -0.84, 0.03], [0.34, -0.9, 0], [0.62, -0.62, 0.03], [0.93, -0.41, 0], [0.88, -0.15, 0.03],
  [-0.55, -0.17, 0.38], [-0.05, -0.19, 0.52], [0.46, -0.2, 0.4], [-0.6, -0.39, 0.34], [-0.18, -0.42, 0.56], [0.26, -0.44, 0.48], [-0.32, -0.66, 0.36], [0.1, -0.63, 0.4],
];
const ICE_FACES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 13], [1, 10, 13], [1, 2, 10], [2, 3, 10], [3, 11, 10], [3, 4, 11], [10, 11, 14], [10, 14, 13], [4, 5, 11], [5, 6, 11], [6, 12, 11], [11, 12, 14], [12, 15, 14], [6, 7, 12], [7, 8, 12], [8, 15, 12], [8, 9, 15],
  [0, 16, 27], [0, 27, 13], [13, 27, 28], [13, 28, 14], [14, 28, 15], [15, 28, 29], [15, 29, 9], [9, 29, 26], [16, 17, 30], [16, 30, 27], [27, 30, 31], [27, 31, 28], [28, 31, 32], [28, 32, 29], [29, 32, 24], [29, 25, 26], [29, 24, 25],
  [17, 18, 30], [18, 19, 30], [30, 19, 33], [30, 33, 31], [31, 33, 34], [31, 34, 32], [32, 34, 24], [19, 20, 33], [20, 21, 33], [33, 21, 22], [33, 22, 34], [34, 22, 23], [34, 23, 24],
];

/** 光从左上方来，按每个面的朝向定明暗；水下的整体偏蓝，越深越暗。 */
function iceColor(a: IcePoint, b: IcePoint, c: IcePoint): Rgb {
  const [ux, uy, uz, vx, vy, vz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2], c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const [x, y, z] = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const light = Math.max(0, (-0.55 * x + 0.62 * y + 0.56 * z) * Math.sign(z) / Math.hypot(x, y, z));
  const height = (a[1] + b[1] + c[1]) / 3;
  if (height > 0) return mix([128, 178, 216], WHITE, Math.min(1, 0.08 + light * 0.96));
  return mix(mix([76, 150, 212], [214, 240, 252], Math.min(1, 0.04 + light * 1.02)), [30, 96, 172], -height * 0.34);
}

export function drawIceberg(g: Context, place: (x: number, y: number) => Point) {
  g.lineWidth = 1;
  g.lineJoin = 'round';
  ICE_FACES.forEach((face) => {
    const [a, b, c] = face.map((index) => ICE_POINTS[index]);
    g.fillStyle = g.strokeStyle = css(iceColor(a, b, c));
    g.beginPath();
    [a, b, c].forEach(([x, y]) => g.lineTo(...place(x, y)));
    g.closePath();
    g.fill();
    g.stroke(); // 盖住相邻两面之间的细缝
  });
}

export const LANE_COLORS = ['#ffffff', '#ffffff', '#aebcff', '#ffd84d', '#ff8fa8', '#6ff0e0'];

// —— 奶茶：额度喝到见底，一颗珍珠是一次。画在 100×136 的坐标里 ——
export const CUP = { width: 100, height: 136, top: 40, bottom: 126 };
export const MAX_PEARLS = 60;
export type CupLayer = 'back' | 'tea' | 'front';
const cupWall = (y: number) => 14 + (y - 32) / 96 * 10;

function pearls(count: number): Placed[] {
  const wanted = Math.min(MAX_PEARLS, count);
  let placed: Placed[] = [];
  for (let radius = 6.2, tries = 0; tries < 30; tries++, radius *= 0.95) {
    placed = [];
    let y = CUP.bottom - 1.5 - radius;
    for (let row = 0; placed.length < wanted && y > 62; row++, y -= radius * 1.86) {
      const left = cupWall(y) + 3.2 + radius;
      const capacity = Math.max(1, Math.floor((CUP.width - left * 2) / (radius * 2.12)) + 1 - row % 2);
      const inRow = Math.min(capacity, wanted - placed.length);
      const shift = inRow < capacity ? (hash(row) - 0.5) * radius * 2 : 0;
      for (let i = 0; i < inRow; i++) placed.push({ x: 50 + (i - (inRow - 1) / 2) * radius * 2.12 + shift, y, radius });
    }
    if (placed.length >= wanted && y > 72) break;
  }
  return placed;
}

/** 不传 layer 时画完整的一杯；分层时茶总是满的，由主画面控制喝到哪。 */
export function drawCup(g: Context, count: number, layer?: CupLayer) {
  const body = new Path2D('M14 32H86L76.6 120Q76 128 68 128H32Q24 128 23.4 120Z');
  if (!layer || layer === 'back') {
    g.fillStyle = '#ffe3d6';
    g.fill(body);
  }
  if (!layer || layer === 'tea') {
    const y = CUP.bottom - (CUP.bottom - CUP.top) * (layer ? 1 : 0.55);
    g.save();
    g.clip(body);
    g.translate(0, y);
    g.fillStyle = '#f7b765';
    g.fillRect(0, 0, 100, 140);
    g.fillStyle = '#ffd08a';
    g.fill(new Path2D('M0 0H100V26C78 40 66 14 48 27C32 38 18 20 0 32Z'));
    g.fillStyle = '#fff0d4';
    g.fill(new Path2D('M0 0H100V9C80 18 66 5 50 11C34 17 20 6 0 13Z'));
    g.restore();
  }
  if (layer && layer !== 'front') return;
  // 吸管
  g.save();
  g.translate(58, 60);
  g.rotate(0.16);
  roundRect(g, -4.5, -68, 9, 126, 4, '#5b3df0');
  g.clip();
  g.fillStyle = '#c9beff';
  for (let y = -76; y < 64; y += 14) {
    g.beginPath();
    g.moveTo(-6, y + 7);
    g.lineTo(6, y);
    g.lineTo(6, y + 5.5);
    g.lineTo(-6, y + 12.5);
    g.fill();
  }
  g.restore();
  pearls(count).forEach(({ x, y, radius }) => {
    disc(g, x, y, radius, '#3f1222');
    disc(g, x - radius * 0.32, y - radius * 0.36, radius * 0.24, '#a45f73');
  });
  // 杯身、杯盖和高光
  g.strokeStyle = '#ffffff';
  g.lineJoin = g.lineCap = 'round';
  g.lineWidth = 3.6;
  g.stroke(body);
  roundRect(g, 8, 23, 84, 11, 5.5, '#ffffff');
  roundRect(g, 13, 18.5, 74, 7, 3.5, '#ffd9c9');
  g.lineWidth = 2.2;
  for (const quarter of [1, 2]) {
    const y = CUP.top + quarter * (CUP.bottom - CUP.top) / 4;
    g.beginPath();
    g.moveTo(CUP.width - cupWall(y) - 4, y);
    g.lineTo(CUP.width - cupWall(y) - 11, y);
    g.stroke();
  }
  roundRect(g, 22, 48, 4.6, 34, 2.3, 'rgba(255,255,255,.92)');
  roundRect(g, 23.2, 85, 4.6, 6, 2.3, 'rgba(255,255,255,.92)');
}
