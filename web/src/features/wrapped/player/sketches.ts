import { PALETTE, STACK_ORDER } from '../models';
import type { Review } from '../review';
import type { CompactNumber, PageId } from '../copy';
import { boundsOf, CUP, drawCup, hourColor, iceFaces, LANE_COLORS, mirrorCount, packCircles, placeStickers } from './artwork';
import { createCanvas, css, disc, hash, mixCss, NUMBER_FONT, rgb, roundRect, TAU, type Context, type Point } from './draw';

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** 总结页的一张小图，坐标都是画布像素。 */
export interface SketchBox extends Box {
  id: PageId;
  background: string;
  /** 总量那格要画的数字。 */
  number?: CompactNumber;
  /** narrow：文字占左侧，图让到右边；tall：文字放大，图压到下半部。 */
  room?: 'narrow' | 'tall';
}

/** 按天点亮时露出的范围：年轮从里到外，其余从左到右。 */
export type Reveal = { kind: 'ring'; x: number; y: number; from: number; to: number } | { kind: 'sweep'; from: number; to: number; progress?: Float32Array };

export type Icons = ReadonlyMap<string, HTMLCanvasElement>;

interface Usage {
  review: Review;
  icons: Icons;
  textFont: string;
  daily: Float32Array[];
  hourly: Map<number, Float32Array>;
  totals: number[];
  /** 到每一天结束时的累计占比。 */
  progress: Float32Array;
}

type Sketch = (g: Context, box: SketchBox, usage: Usage) => Reveal | void;

const COLOR_COUNT = PALETTE.length;
const total = (values: ArrayLike<number>) => Array.from(values).reduce((sum, value) => sum + value, 0);

function summarize(review: Review, icons: Icons, textFont: string): Usage {
  const daily = Array.from({ length: review.days }, () => new Float32Array(COLOR_COUNT));
  const hourly = new Map<number, Float32Array>();
  review.activity.forEach(([hour, model, tokens]) => {
    const { color } = review.models[model];
    daily[Math.floor(hour / 24)][color] += tokens;
    const cell = hourly.get(hour) ?? new Float32Array(COLOR_COUNT);
    cell[color] += tokens;
    hourly.set(hour, cell);
  });
  const totals = daily.map(total);
  let reached = 0;
  return { review, icons, textFont, daily, hourly, totals, progress: Float32Array.from(totals, (value) => (reached += value) / review.tokens) };
}

/** 各颜色用量的平滑曲线；positions 给出每天在 0 到 1 之间的位置，附近没有样本时取最近一天。 */
function smoothColors({ daily, totals }: Usage, samples: number, spread: number, positions: (day: number) => number): Float32Array[] {
  const curves = Array.from({ length: COLOR_COUNT }, () => new Float32Array(samples));
  for (let i = 0; i < samples; i++) {
    const at = i / (samples - 1);
    let weight = 0;
    let nearest = -1;
    daily.forEach((colors, day) => {
      const distance = Math.abs(positions(day) - at);
      if (totals[day] && (nearest < 0 || distance < Math.abs(positions(nearest) - at))) nearest = day;
      if (distance > spread * 3.2) return;
      const part = Math.exp(-((distance / spread) ** 2) / 2);
      weight += part;
      colors.forEach((value, color) => { curves[color][i] += value * part; });
    });
    if (weight < 1e-9) daily[nearest].forEach((value, color) => { curves[color][i] = value; });
    else curves.forEach((curve) => { curve[i] /= weight; });
  }
  return curves;
}

/** 圆形小图靠右下角，左侧给文字留位。 */
function roundSpot({ x, y, width, height }: Box) {
  const radius = Math.min(height * 0.405, (width * 0.585 - height * 0.075) / 2);
  return { radius, x: x + width - radius - height * 0.075, y: y + height - radius - height * 0.075 };
}

const SKETCHES: Partial<Record<PageId, Sketch>> = {
  // 年轮：几天一圈，同色相连的钟点连成一段弧
  rings(g, { x: left, y: top, width, height }, { review: { days }, hourly }) {
    const outer = Math.min(height * 0.435, width * 0.33);
    const [x, y] = [left + width - outer - height * 0.055, top + height / 2];
    const group = Math.ceil(days / 46);
    const rings = Math.ceil(days / group);
    const inner = outer * 0.17;
    const gap = (outer - inner) / Math.max(rings, 14);
    const thickness = gap * 0.74;
    g.lineWidth = thickness;
    const arc = (radius: number, from: number, to: number, color: string, cap: CanvasLineCap) => {
      g.strokeStyle = color;
      g.lineCap = cap;
      g.beginPath();
      g.arc(x, y, radius, from, to);
      g.stroke();
    };
    for (let ring = 0; ring < Math.max(rings, 14); ring++) {
      const radius = inner + (ring + 0.5) * gap;
      arc(radius, 0, TAU, 'rgba(255,255,255,.055)', 'butt');
      if (ring >= rings) continue;
      const top24 = Array.from({ length: 24 }, (_, hour) => {
        const colors = new Float32Array(COLOR_COUNT);
        for (let day = ring * group; day < Math.min(days, (ring + 1) * group); day++) hourly.get(day * 24 + hour)?.forEach((value, color) => { colors[color] += value; });
        const highest = Math.max(...colors);
        return highest > 0 ? colors.indexOf(highest) : -1;
      });
      const start = Math.max(0, top24.findIndex((color, hour) => color !== top24[(hour + 23) % 24]));
      for (let passed = 0, run = 1; passed < 24; passed += run) {
        const hour = (passed + start) % 24;
        run = 1;
        while (passed + run < 24 && top24[(hour + run) % 24] === top24[hour]) run++;
        if (top24[hour] < 0) continue;
        const cap = run === 24 ? 0 : Math.min(thickness * 0.62 / radius, run * TAU / 24 * 0.42);
        arc(radius, hour / 24 * TAU - TAU / 4 + cap, (hour + run) / 24 * TAU - TAU / 4 - cap, PALETTE[top24[hour]], 'round');
      }
    }
    return { kind: 'ring', x, y, from: inner, to: outer };
  },

  // 总量：字里流动的是各模型的占比，从左到右就是从年初到年末
  total(g, { x, y, width, height, number }, usage) {
    const { value, unit } = number!;
    const fonts = (size: number) => [`800 ${size}px ${NUMBER_FONT}`, `900 ${size * 0.4}px ${usage.textFont}`];
    const measure = (size: number) => fonts(size).map((font, index) => { g.font = font; return g.measureText(index ? unit : value).width; });
    const natural = measure(height * 0.86);
    const size = height * 0.86 * Math.min(1, width * 0.56 / (natural[0] + natural[1] + height * 0.043));
    const [valueWidth, unitWidth] = measure(size);
    const text = createCanvas(valueWidth + unitWidth + size * 0.1, height);
    const { width: textWidth } = text.canvas;
    const baseline = height / 2 + size * 0.335;
    fonts(size).forEach((font, index) => {
      text.font = font;
      text.fillText(index ? unit : value, index * (valueWidth + size * 0.04), baseline);
    });
    text.globalCompositeOperation = 'source-in';
    const flow = createCanvas(textWidth, height);
    const samples = 180;
    const curves = smoothColors(usage, samples, 0.03, (day) => usage.progress[day] - usage.totals[day] / usage.review.tokens / 2);
    const [flowTop, flowHeight] = [baseline - size * 0.76, size * 0.86];
    const reached = new Float32Array(samples);
    for (const color of STACK_ORDER) {
      flow.fillStyle = PALETTE[color];
      flow.beginPath();
      for (let i = 0; i < samples; i++) flow.lineTo(i / (samples - 1) * textWidth, flowTop + flowHeight * (1 - reached[i]) + 0.6);
      for (let i = 0; i < samples; i++) reached[i] += curves[color][i] / (curves.reduce((sum, curve) => sum + curve[i], 0) || 1);
      for (let i = samples - 1; i >= 0; i--) flow.lineTo(i / (samples - 1) * textWidth, flowTop + flowHeight * (1 - reached[i]));
      flow.fill();
    }
    text.drawImage(flow.canvas, 0, 0);
    const from = x + height * 0.11;
    g.drawImage(text.canvas, from, y);
    return { kind: 'sweep', from, to: from + textWidth, progress: usage.progress };
  },

  // 天际线：一周一栋，从色块底边长出来
  days(g, { x, y, width, height, room }, { review: { days }, daily }) {
    const group = days > 60 ? 7 : 1;
    const columns = Array.from({ length: Math.ceil(days / group) }, (_, index) => {
      const colors = new Float32Array(COLOR_COUNT);
      daily.slice(index * group, (index + 1) * group).forEach((day) => day.forEach((value, color) => { colors[color] += value; }));
      return colors;
    });
    const highest = Math.max(...columns.map(total));
    const padding = height * 0.1;
    const from = x + (room ? width * 0.4 : padding);
    const pitch = (x + width - padding - from) / columns.length;
    const building = Math.min(pitch * 0.7, height * 0.16);
    columns.forEach((colors, index) => {
      const used = total(colors);
      if (!used) return;
      const tall = Math.max(building * 0.5, used / highest * height * 0.52);
      const left = from + (index + 0.5) * pitch - building / 2;
      g.save();
      g.beginPath();
      g.roundRect(left, y + height - tall, building, tall + 4, [building * 0.3, building * 0.3, 0, 0]);
      g.clip();
      let bottom = y + height;
      for (const color of STACK_ORDER) {
        const part = colors[color] / used * tall;
        g.fillStyle = PALETTE[color];
        if (part) g.fillRect(left, bottom - part - 0.5, building, part + 1);
        bottom -= part;
      }
      g.restore();
    });
    return { kind: 'sweep', from, to: x + width - padding };
  },

  // 二十四小时：花瓣长短是请求数，最忙的一瓣用白点指出
  hours(g, box, { review: { hourlyRequests, peakHour } }) {
    const { x, y, radius } = roundSpot(box);
    const inner = radius * 0.34;
    const gap = radius * 0.012;
    const petal = (hour: number, length: number, color: string) => {
      const [from, to] = [hour / 24 * TAU - TAU / 4, (hour + 1) / 24 * TAU - TAU / 4];
      const corner = Math.min(radius * 0.035, (length - inner) * 0.45);
      const [start, end] = [from + gap / length, to - gap / length];
      const at = (angle: number, distance: number): Point => [x + Math.cos(angle) * distance, y + Math.sin(angle) * distance];
      g.fillStyle = color;
      g.beginPath();
      g.arc(x, y, inner, from + gap / inner, to - gap / inner);
      g.lineTo(...at(end, length - corner));
      g.quadraticCurveTo(...at(end, length), ...at(end - corner / length, length));
      g.arc(x, y, length, end - corner / length, start + corner / length, true);
      g.quadraticCurveTo(...at(start, length), ...at(start, length - corner));
      g.closePath();
      g.fill();
    };
    hourlyRequests.forEach((requests, hour) => {
      petal(hour, radius, 'rgba(255,255,255,.055)');
      petal(hour, Math.sqrt(inner ** 2 + (radius ** 2 - inner ** 2) * Math.max(0.012, requests / hourlyRequests[peakHour])), css(hourColor(hour + 0.5)));
    });
    const angle = (peakHour + 0.5) / 24 * TAU - TAU / 4;
    disc(g, x + Math.cos(angle) * inner * 0.62, y + Math.sin(angle) * inner * 0.62, radius * 0.045, '#ffffff');
  },

  // 模型之河：左右贯穿整个色块
  lead(g, { x, y, width, height, room }, usage) {
    const samples = 220;
    const { days } = usage.review;
    const curves = smoothColors(usage, samples, Math.max(0.012, 5 / days), (day) => (day + 0.5) / days);
    const sums = Array.from({ length: samples }, (_, index) => curves.reduce((sum, curve) => sum + curve[index], 0));
    const highest = Math.max(...sums);
    const [limit, center] = room === 'tall' ? [0.46, 0.735] : [0.6, 0.655];
    const thickness = sums.map((value) => Math.pow(value / highest, 0.86) * height * limit);
    const from = x + (room === 'narrow' ? width * 0.36 : 0);
    const across = (index: number) => from - 1 + index / (samples - 1) * (x + width - from + 2);
    const edge = thickness.map((value, index) => y + height * (center + 0.022 * Math.sin(index / samples * TAU * 1.1 + 0.4)) + value / 2);
    for (const color of STACK_ORDER) {
      g.fillStyle = PALETTE[color];
      g.beginPath();
      edge.forEach((bottom, index) => g.lineTo(across(index), bottom));
      for (let i = samples - 1; i >= 0; i--) {
        const part = sums[i] ? thickness[i] * curves[color][i] / sums[i] : 0;
        edge[i] -= part;
        // 多画一点点，相邻两色之间才没有缝。
        g.lineTo(across(i), edge[i] - (part > 0.2 ? 0.7 : 0));
      }
      g.fill();
    }
    return { kind: 'sweep', from, to: x + width };
  },

  // 费用：硬币紧挨着堆在角落
  cost(g, { x, y, width, height }, { review: { coins }, icons }) {
    const placed = packCircles(coins.map(({ cost }) => Math.sqrt(cost / coins[0].cost)), 1.15);
    const bounds = boundsOf(placed, (index) => placed[index].radius);
    const scale = Math.min(Math.min(width * 0.54, height) / (bounds.right - bounds.left), height * 0.56 / (bounds.top - bounds.bottom));
    const margin = height * 0.075;
    coins.forEach(({ color, brand }, index) => {
      const [centerX, centerY] = [x + width - margin - (bounds.right - placed[index].x) * scale, y + height - margin - (bounds.top - placed[index].y) * scale];
      const radius = placed[index].radius * scale - height * 0.006;
      disc(g, centerX, centerY, radius, mixCss(PALETTE[color], '#ffffff', 0.45));
      disc(g, centerX, centerY, radius * 0.87, PALETTE[color]);
      const icon = brand && icons.get(brand.logo.id);
      if (icon && radius > height * 0.036) g.drawImage(icon, centerX - radius * 0.47, centerY - radius * 0.47, radius * 0.94, radius * 0.94);
    });
  },

  // 缓存：一瓣是新内容，其余都是它的倒影
  cache(g, box, { review }) {
    const { x, y, radius } = roundSpot(box);
    const petals = mirrorCount(review);
    const width = Math.sin(Math.PI / petals) * 1.04 * radius;
    const fresh = Math.round(petals * 0.84) % petals;
    const petal = (turn: number, from: number, to: number, scale: number, color: string) => {
      const [start, length, half] = [from * radius, (to - from) * radius, width * scale];
      g.save();
      g.translate(x, y);
      g.rotate(turn / petals * TAU - TAU / 4);
      g.fillStyle = color;
      g.beginPath();
      g.moveTo(start, 0);
      g.bezierCurveTo(start + length * 0.34, -half * 0.92, start + length * 0.66, -half * 1.26, start + length * 0.9, -half * 0.72);
      g.quadraticCurveTo(start + length * 1.02, 0, start + length * 0.9, half * 0.72);
      g.bezierCurveTo(start + length * 0.66, half * 1.26, start + length * 0.34, half * 0.92, start, 0);
      g.fill();
      g.restore();
    };
    const each = (paint: (index: number) => void) => { for (let i = 0; i < petals; i++) paint(i); };
    const layers = [[0.16, 1, 1, '#0d8f9e', '#ff9929'], [0.34, 0.93, 0.72, '#5eead4', '#ffd654'], [0.5, 0.85, 0.44, '#dbfff5', '#fff2c2'], [0.6, 0.78, 0.22, '#8c7ded', '#fa594a']] as const;
    each((index) => petal(index + 0.5, 0.18, 0.86, 0.7, '#2954b8'));
    // 新内容那一瓣最后画，压在两侧之上。
    each((offset) => { const index = (fresh + 1 + offset) % petals; layers.forEach(([from, to, scale, mirrored, original]) => petal(index, from, to, scale, index === fresh ? original : mirrored)); });
    each((index) => petal(index + 0.5, 0.05, 0.44, 0.52, index === fresh || (index + 1) % petals === fresh ? '#ffba33' : '#21c2bd'));
    each((index) => petal(index + 0.5, 0.1, 0.34, 0.26, '#dbfff5'));
    disc(g, x, y, radius * 0.085, '#062a3a');
    disc(g, x, y, radius * 0.045, '#ffd654');
  },

  // 工具：带白边的贴纸
  tools(g, { x, y, width, height }, { review: { clients }, icons }) {
    const { stickers, bounds } = placeStickers(clients!.items);
    const scale = Math.min(Math.min(width * 0.53, height * 1.08) / (bounds.right - bounds.left), height * (width > height * 1.6 ? 0.84 : 0.74) / (bounds.top - bounds.bottom));
    const margin = height * 0.06;
    stickers.forEach((sticker) => {
      const size = sticker.size * scale;
      const border = size * 0.022 + height * 0.012;
      g.save();
      g.translate(x + width - margin - (bounds.right - sticker.x) * scale, y + height - margin - (sticker.y - bounds.bottom) * scale);
      g.rotate(-sticker.tilt);
      g.shadowColor = 'rgba(90,40,10,.2)';
      g.shadowBlur = height * 0.035;
      g.shadowOffsetY = height * 0.012;
      roundRect(g, -size / 2, -size / 2, size, size, size * 0.25, '#ffffff');
      g.shadowColor = 'transparent';
      roundRect(g, border - size / 2, border - size / 2, size - border * 2, size - border * 2, size * 0.25 - border * 0.8, sticker.color);
      const icon = icons.get(sticker.client.brand!.logo.id);
      if (icon) g.drawImage(icon, -size * 0.27, -size * 0.27, size * 0.54, size * 0.54);
      g.restore();
    });
  },

  // 并发：光条从地平线冲向色块底边
  parallel(g, { x, y, width, height, room }) {
    const horizon = y + height * (room === 'tall' ? 0.62 : room === 'narrow' ? 0.3 : 0.49);
    const center = x + width * (room === 'narrow' ? 0.74 : 0.56);
    const unit = height * 0.66;
    Array.from({ length: 190 }, (_, index) => ({
      side: (index * 0.6180339887 % 1 - 0.5) * 11, depth: 0.82 + 8.5 * Math.pow(hash(index * 3 + 2), 1.25), length: 0.5 + 1.1 * hash(index * 5 + 1), color: LANE_COLORS[Math.floor(hash(index + 60) * 6)],
    })).sort((left, right) => right.depth - left.depth).forEach(({ side, depth, length, color }) => {
      if (room === 'narrow' && side < -1.1) return;
      const [near, far] = [unit / depth, unit / (depth + length * (0.55 + depth * 0.16))];
      const [tailX, tailY, headX, headY] = [center + side * far, horizon + far * 0.9, center + side * near, horizon + near * 0.9];
      const distance = Math.hypot(headX - tailX, headY - tailY) || 1;
      const [normalX, normalY] = [-(headY - tailY) / distance, (headX - tailX) / distance];
      const [head, tail] = [near * 0.024, far * 0.012];
      const gradient = g.createLinearGradient(tailX, tailY, headX, headY);
      gradient.addColorStop(0, css(rgb(color), 0));
      gradient.addColorStop(0.75, css(rgb(color), 0.92));
      gradient.addColorStop(1, color);
      g.fillStyle = gradient;
      g.beginPath();
      g.moveTo(tailX + normalX * tail, tailY + normalY * tail);
      g.lineTo(headX + normalX * head, headY + normalY * head);
      g.arc(headX, headY, head, Math.atan2(normalY, normalX), Math.atan2(-normalY, -normalX), true);
      g.lineTo(tailX - normalX * tail, tailY - normalY * tail);
      g.fill();
    });
  },

  // 模型脊线：只画用得最多的十二个
  models(g, { x, y, width, height, background }, { review: { models, activity, days } }) {
    const daily = models.map(() => new Float32Array(days));
    activity.forEach(([hour, model, tokens]) => { daily[model][Math.floor(hour / 24)] += tokens; });
    const rows = models.map((model, index) => ({ model, daily: daily[index] })).slice(0, 12).sort((left, right) => left.model.firstDay.localeCompare(right.model.firstDay));
    const samples = 160;
    const spread = Math.max(0.9, days / 90);
    const [from, to] = [x + width * 0.34, x + width - height * 0.1];
    const across = (step: number) => from + step / samples * (to - from);
    g.lineWidth = height * 0.014;
    g.lineJoin = g.lineCap = 'round';
    [...rows].reverse().forEach(({ model, daily: used }, order) => {
      const smooth = Array.from({ length: samples + 1 }, (_, step) => {
        const day = step / samples * (days - 1);
        return used.reduce((sum, value, near) => sum + value * Math.exp(-((near - day) ** 2) / 2 / spread ** 2), 0);
      });
      const highest = Math.max(...smooth) || 1;
      const baseline = y + height * (0.9 - 0.4 * (rows.length - 1 - order) / Math.max(1, rows.length - 1));
      const amplitude = height * 0.34 * (0.16 + 0.84 * Math.pow(model.tokens / models[0].tokens, 0.45));
      const first = Math.max(0, smooth.findIndex((value) => value > highest * 0.004) - 2);
      const ridge = new Path2D();
      smooth.slice(first).forEach((value, index) => ridge.lineTo(across(first + index), baseline - amplitude * Math.pow(value / highest, 0.85)));
      const body = new Path2D(ridge);
      body.lineTo(across(samples), baseline + 2);
      body.lineTo(across(first), baseline + 2);
      g.fillStyle = background;
      g.fill(body);
      g.strokeStyle = mixCss(PALETTE[model.color], '#ffffff', model.color === 0 || model.color === 6 ? 0.28 : 0.08);
      g.stroke(ridge);
    });
    return { kind: 'sweep', from, to };
  },

  // 冰山
  reading(g, { x, y, width, height }) {
    const level = y + height * 0.58;
    const [half, depth] = [Math.min(height * 0.4, width * 0.27), height * 0.37];
    const center = x + width - half - height * 0.09;
    const polygon = (points: readonly Point[], color: string) => {
      g.fillStyle = g.strokeStyle = color;
      g.lineWidth = 1;
      g.beginPath();
      points.forEach((point) => g.lineTo(...point));
      g.closePath();
      g.fill();
      g.stroke();
    };
    g.fillStyle = '#1666b8';
    g.fillRect(x, level + depth * 0.3, width, height);
    g.fillStyle = '#0c4a92';
    g.fillRect(x, level + depth * 0.78, width, height);
    const place = ([px, py]: Point): Point => [center + px * half, level - py * depth];
    iceFaces(place).forEach(({ corners, color }) => polygon(corners, color));
    polygon(([[-0.2, -0.01], [0.02, 0.46], [0.22, -0.01]] as Point[]).map(place), '#ffffff');
    polygon(([[0.02, 0.46], [0.22, -0.01], [0.05, -0.01]] as Point[]).map(place), '#c4e2f6');
    g.fillStyle = 'rgba(255,255,255,.55)';
    g.fillRect(x, level - height * 0.01, width, height * 0.01);
  },

  quota(g, { x, y, width, height }, { review: { quota } }) {
    const scale = Math.min(height * 0.84 / CUP.height, width * 0.52 / CUP.width);
    g.save();
    g.translate(x + width - 97 * scale - height * 0.06, y + height * 0.93 - 128 * scale);
    g.scale(scale, scale);
    drawCup(g, quota!.emptyCycles);
    g.restore();
  },
};

/** 依次画出各个色块的小图，返回按天点亮时各自露出的范围。fill 时连底色一起画。 */
export function paintSketches(g: Context, review: Review, boxes: readonly SketchBox[], radius: number, icons: Icons, textFont: string, fill: boolean): Map<PageId, Reveal> {
  const usage = summarize(review, icons, textFont);
  const reveals = new Map<PageId, Reveal>();
  boxes.forEach((box) => {
    g.save();
    g.beginPath();
    g.roundRect(box.x, box.y, box.width, box.height, radius);
    if (fill) {
      g.fillStyle = box.background;
      g.fill();
    }
    g.clip();
    const reveal = SKETCHES[box.id]?.(g, box, usage);
    if (reveal) reveals.set(box.id, reveal);
    g.restore();
  });
  return reveals;
}
