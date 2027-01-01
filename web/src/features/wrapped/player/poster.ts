import { titleLines, type CompactNumber, type PageId, type ReviewCopy } from '../copy';
import type { Review } from '../review';
import { createCanvas, NUMBER_FONT, type Context } from './draw';
import { paintSketches, type Box, type Icons, type SketchBox } from './sketches';

/** 总结页和分享图共用的一个色块。 */
export interface SummaryTile {
  id: PageId;
  wide: boolean;
  value: string;
  caption: string;
  /** 称号的理由，只有年轮那格有。 */
  reason?: string;
  number?: CompactNumber;
  background: string;
  ink: string;
}

export type PlacedTile = SummaryTile & Box;

// 横版右侧每行三格，数字是各块占的格数；不同块数各有一种铺满的排法。
const LANDSCAPE_ROWS: Record<number, number[][]> = {
  1: [[3]], 2: [[3], [3]], 3: [[3], [3], [3]], 4: [[2, 1], [3], [3]], 5: [[2, 1], [1, 2], [3]], 6: [[2, 1], [1, 2], [2, 1]], 7: [[2, 1], [1, 2], [1, 1, 1]], 8: [[2, 1], [1, 1, 1], [1, 1, 1]],
};

/** 横版右侧共九格、竖版年轮下最多七块（矮屏手机五块），放不下的从后面舍去。 */
export const fitTiles = ([rings, total, ...rest]: SummaryTile[], portrait: boolean, low = false) => [rings, total, ...rest.slice(0, portrait ? low ? 5 : 7 : 9 - rest.filter(({ wide }) => wide).length)];

/** 年轮占大格，总量在它下面，其余按行填满。 */
export function layoutTiles([rings, total, ...rest]: readonly SummaryTile[], area: Box, gap: number, portrait: boolean): PlacedTile[] {
  const { x, y, width, height } = area;
  const place = (tile: SummaryTile, left: number, top: number, tileWidth: number, tileHeight: number): PlacedTile => ({ ...tile, x: left, y: top, width: tileWidth, height: tileHeight });
  if (portrait) {
    const ringHeight = Math.min(width * 0.56, height * 0.32);
    const totalHeight = height * 0.145;
    const lead = rest.find(({ id }) => id === 'lead');
    const others = rest.filter(({ id }) => id !== 'lead').slice(0, 6);
    const rows: SummaryTile[][] = [];
    for (let i = 0; i < others.length; i += 2) rows.push(others.slice(i, i + 2));
    if (lead) rows.splice(Math.min(1, rows.length), 0, [lead]);
    const top = y + ringHeight + totalHeight + gap * 2;
    const rowHeight = Math.min(height * 0.17, (y + height - top - gap * (rows.length - 1)) / Math.max(1, rows.length));
    return [
      place(rings, x, y, width, ringHeight), place(total, x, y + ringHeight + gap, width, totalHeight),
      ...rows.flatMap((row, order) => {
        const tileWidth = (width - gap * (row.length - 1)) / row.length;
        return row.map((tile, index) => place(tile, x + index * (tileWidth + gap), top + order * (rowHeight + gap), tileWidth, rowHeight));
      }),
    ];
  }
  const column = (width - 4 * gap) / 5;
  const row = (height - 2 * gap) / 3;
  const leftWidth = rest.length ? 2 * column + gap : width;
  const pool = [...rest];
  const rows = LANDSCAPE_ROWS[rest.length] ?? [];
  const rowHeight = (height - (rows.length - 1) * gap) / Math.max(1, rows.length);
  return [
    place(rings, x, y, leftWidth, 2 * row + gap), place(total, x, y + 2 * (row + gap), leftWidth, row),
    ...rows.flatMap((spans, order) => {
      let left = x + leftWidth + gap;
      return spans.map((span) => {
        const [tile] = pool.splice(Math.max(0, pool.findIndex(({ wide }) => wide === span > 1)), 1);
        const tileWidth = span * column + (span - 1) * gap;
        const placed = place(tile, left, y + order * (rowHeight + gap), tileWidth, rowHeight);
        left += tileWidth + gap;
        return placed;
      });
    }),
  ];
}

interface PosterOptions {
  review: Review;
  copy: ReviewCopy;
  tiles: SummaryTile[];
  portrait: boolean;
  icons: Icons;
  logo: HTMLImageElement | null;
  textFont: string;
}

/** 画出可以直接分享的图片，内容与总结页一致。 */
export function drawPoster({ review, copy, tiles, portrait, icons, logo, textFont }: PosterOptions): HTMLCanvasElement {
  const [width, height, margin, top, gap] = portrait ? [1800, 2700, 84, 196, 26] : [2800, 1660, 96, 188, 28];
  const g = createCanvas(width, height);
  g.fillStyle = '#ffffff';
  g.fillRect(0, 0, width, height);
  const placed = layoutTiles(fitTiles(tiles, portrait), { x: margin, y: top, width: width - margin * 2, height: height - top - margin }, gap, portrait);
  paintSketches(g, review, placed.map((tile): SketchBox => ({ ...tile, room: portrait ? (tile.id === 'days' ? 'narrow' : 'tall') : undefined })), 36, icons, textFont, true);

  const middle = top / 2 + 14;
  if (logo?.naturalWidth) g.drawImage(logo, margin, middle - 42, 84, 84);
  g.fillStyle = '#14172a';
  g.font = `900 50px ${textFont}`;
  g.textBaseline = 'middle';
  g.fillText('Keeper', margin + 104, middle);
  g.textAlign = 'right';
  g.fillText(copy.summary.poster(review.year), width - margin, middle);
  g.textBaseline = 'alphabetic';
  placed.forEach((tile) => {
    g.fillStyle = tile.ink;
    g.textAlign = 'left';
    if (tile.id === 'rings') labelRings(g, tile, textFont, portrait);
    else if (tile.id === 'total') labelTotal(g, tile, textFont, portrait);
    else labelTile(g, tile, textFont, portrait);
  });
  return g.canvas;
}

/** 按 size 设置字号；太长时缩小到放得进 limit。 */
function setFont(g: Context, text: string, weight: number, size: number, family: string, limit: number): number {
  g.font = `${weight} ${size}px ${family}`;
  const fitted = Math.min(size, size * limit / (g.measureText(text).width || 1));
  g.font = `${weight} ${fitted}px ${family}`;
  return fitted;
}

function labelRings(g: Context, { x, y, width, height, value, caption, reason }: PlacedTile, font: string, portrait: boolean) {
  const left = x + height * 0.065;
  const lines = titleLines(value);
  const longest = lines.reduce((best, line) => (line.length > best.length ? line : best));
  const size = setFont(g, longest, 900, height * (portrait ? 0.2 : 0.148) * (lines.length > 1 ? 0.8 : 1), font, width * (portrait ? 0.44 : 0.33));
  let baseline = y + height * 0.065 + size * 0.86;
  lines.forEach((line, index) => {
    if (index) baseline += size * 1.08;
    g.fillText(line, left, baseline);
  });
  if (reason) {
    g.globalAlpha = 0.82;
    setFont(g, reason, 900, height * (portrait ? 0.062 : 0.043), font, width * (portrait ? 0.42 : 0.31));
    g.fillText(reason, left, baseline + height * (portrait ? 0.115 : 0.078));
    g.globalAlpha = 1;
  }
  setFont(g, caption, 900, height * (portrait ? 0.092 : 0.07), font, width * 0.3);
  g.fillText(caption, left, y + height * 0.925);
}

function labelTotal(g: Context, { x, y, width, height, value, caption }: PlacedTile, font: string, portrait: boolean) {
  const right = x + width - height * 0.12;
  g.textAlign = 'right';
  setFont(g, value, 900, height * (portrait ? 0.21 : 0.165), font, width * 0.3);
  g.fillText(value, right, y + height * 0.5);
  g.globalAlpha = 0.82;
  setFont(g, caption, 900, height * (portrait ? 0.135 : 0.095), font, width * 0.34);
  g.fillText(caption, right, y + height * (portrait ? 0.7 : 0.655));
  g.globalAlpha = 1;
}

function labelTile(g: Context, { id, x, y, width, height, wide, value, caption }: PlacedTile, font: string, portrait: boolean) {
  const scale = portrait ? 1.5 : 1;
  const left = x + height * 0.1;
  const named = id === 'lead';
  const size = setFont(g, value, named ? 900 : 800, height * (named ? 0.155 : 0.285) * scale, named ? font : `${NUMBER_FONT},${font}`, width * (wide || portrait ? 0.6 : 0.8));
  const baseline = y + height * 0.085 + size * (named ? 0.95 : 0.74);
  g.fillText(value, left, baseline);
  // 小图占右下角；说明太长就在空格处折成两行，仍放不下再缩小。
  const limit = width * (wide || id === 'parallel' ? 0.8 : portrait ? 0.52 : 0.44);
  const captionSize = height * 0.092 * scale;
  g.font = `900 ${captionSize}px ${font}`;
  const middle = caption.indexOf(' ', Math.floor(caption.length / 2) - 2);
  const lines = g.measureText(caption).width > limit && middle > 0 ? [caption.slice(0, middle), caption.slice(middle + 1)] : [caption];
  lines.forEach((line, index) => {
    setFont(g, line, 900, captionSize, font, limit);
    g.fillText(line, left, baseline + height * 0.15 * scale + index * captionSize * 1.2);
  });
}
