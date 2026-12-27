export type Rgb = readonly [number, number, number];
export type Point = [number, number];
export type Context = CanvasRenderingContext2D;

export const TAU = Math.PI * 2;
export const WHITE: Rgb = [255, 255, 255];
/** 画布里的字体；分享图也用它们，缺字时退回系统字体。 */
export const NUMBER_FONT = 'KeeperReviewNumber';
export const TEXT_FONTS = { hans: 'KeeperReviewHans', hant: 'KeeperReviewHant' } as const;
export const FALLBACK_FONTS = '"PingFang SC","Microsoft YaHei","Noto Sans",system-ui,sans-serif';

export const rgb = (hex: string): Rgb => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;
export const mix = (from: Rgb, to: Rgb, ratio: number): Rgb => [from[0] + (to[0] - from[0]) * ratio, from[1] + (to[1] - from[1]) * ratio, from[2] + (to[2] - from[2]) * ratio];
export const css = (color: Rgb, alpha = 1) => `rgba(${color.map(Math.round).join(',')},${alpha})`;
export const mixCss = (from: string, to: string, ratio: number) => css(mix(rgb(from), rgb(to), ratio));
export const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** 稳定的伪随机数，同一份数据每次画出来都一样。 */
export const hash = (seed: number) => { const value = Math.sin(seed * 127.1 + 3.7) * 43758.5453; return value - Math.floor(value); };

export function createCanvas(width: number, height: number, readable = false): Context {
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(width));
  canvas.height = Math.max(1, Math.round(height));
  const context = canvas.getContext('2d', { willReadFrequently: readable });
  if (!context) throw new Error('canvas is unavailable');
  return context;
}

export function disc(g: Context, x: number, y: number, radius: number, fill: string) {
  g.fillStyle = fill;
  g.beginPath();
  g.arc(x, y, radius, 0, TAU);
  g.fill();
}

export function roundRect(g: Context, x: number, y: number, width: number, height: number, radius: number, fill: string) {
  g.fillStyle = fill;
  g.beginPath();
  g.roundRect(x, y, width, height, radius);
  g.fill();
}

export interface Samples {
  /** 相邻取样点的间距，单位是像素。 */
  step: number;
  left: number;
  right: number;
  top: number;
  bottom: number;
  /** 第 index 个（共 count 个）落在哪个像素上。 */
  at: (index: number, count: number) => Point;
  color: (point: Point) => Rgb;
}

/** 在画布的不透明处按网格取样，点数不超过 count；byColumn 时从左到右排列，否则从上到下。 */
export function sampleImage({ data, width, height }: ImageData, count: number, byColumn = false): Samples {
  const opaque = (x: number, y: number) => data[((y | 0) * width + (x | 0)) * 4 + 3] > 127;
  let [left, right, top, bottom, area] = [width, 0, height, 0, 0];
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (!opaque(x, y)) continue;
      area++;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (!area) throw new Error('nothing to sample');
  const grid = (step: number) => {
    const points: Point[] = [];
    if (byColumn) for (let x = left + step / 2; x < right + 1; x += step) for (let y = top + step / 2; y < bottom + 1; y += step) { if (opaque(x, y)) points.push([x, y]); }
    else for (let y = top + step / 2; y < bottom + 1; y += step) for (let x = left + step / 2; x < right + 1; x += step) { if (opaque(x, y)) points.push([x, y]); }
    return points;
  };
  let step = Math.sqrt(area / count);
  let points = grid(step);
  for (let tries = 0; tries < 60 && points.length > count; tries++) {
    step *= 1.004;
    points = grid(step);
  }
  if (!points.length) points = grid(1);
  return {
    step, left, right, top, bottom,
    at: (index, total) => points[Math.min(points.length - 1, Math.floor((index + 0.5) * points.length / total))],
    color: ([x, y]) => { const offset = ((y | 0) * width + (x | 0)) * 4; return [data[offset], data[offset + 1], data[offset + 2]]; },
  };
}
