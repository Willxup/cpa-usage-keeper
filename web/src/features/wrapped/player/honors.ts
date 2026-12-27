import { sum, type Review } from '../review';
import type { HonorId } from '../copy';
import { disc as drawDisc, roundRect, TAU, type Context } from './draw';

const NAVY = '#15172b';
const WHITE = '#ffffff';
const BLUE = '#2563eb';
const RED = '#fb5a5a';
const PINK = '#db2777';
const GREEN = '#10b981';
const YELLOW = '#ffc21a';
const ORANGE = '#ff8a3d';
const TEAL = '#06b6d4';
const PURPLE = '#7c5cff';
const CREAM = '#fff1d6';

/** 图案用到的几种笔法，坐标都在 100×100 的画布里。 */
function pen(g: Context) {
  return {
    disc: (x: number, y: number, radius: number, color: string) => drawDisc(g, x, y, radius, color),
    oval: (x: number, y: number, radiusX: number, radiusY: number, color: string, angle = 0) => {
      g.fillStyle = color;
      g.beginPath();
      g.ellipse(x, y, radiusX, radiusY, angle, 0, TAU);
      g.fill();
    },
    box: (x: number, y: number, width: number, height: number, radius: number, color: string) => roundRect(g, x, y, width, height, radius, color),
    fill: (color: string, path: string) => {
      g.fillStyle = color;
      g.fill(new Path2D(path));
    },
    line: (color: string, width: number, path: string) => {
      g.strokeStyle = color;
      g.lineWidth = width;
      g.lineCap = g.lineJoin = 'round';
      g.stroke(new Path2D(path));
    },
    erase: (paint: () => void) => {
      g.globalCompositeOperation = 'destination-out';
      paint();
      g.globalCompositeOperation = 'source-over';
    },
    star: (x: number, y: number, radius: number, color: string, points = 4, inner = 0.38) => {
      g.fillStyle = color;
      g.beginPath();
      for (let i = 0; i < points * 2; i++) {
        const angle = (i * Math.PI) / points - Math.PI / 2;
        const length = i % 2 ? radius * inner : radius;
        g.lineTo(x + Math.cos(angle) * length, y + Math.sin(angle) * length);
      }
      g.fill();
    },
    turn: (x: number, y: number, angle: number, paint: () => void) => {
      g.save();
      g.translate(x, y);
      g.rotate(angle);
      g.translate(-x, -y);
      paint();
      g.restore();
    },
  };
}

type Pen = ReturnType<typeof pen>;

/** 永动机没有图案，由专门的 ∞ 队形表现。 */
const ART: Record<Exclude<HonorId, 'perpetual'>, (pen: Pen) => void> = {
  rookie: ({ fill, line, box, disc }) => {
    disc(80, 20, 11, YELLOW);
    line('#0b7a55', 5.5, 'M50 66V36');
    fill(GREEN, 'M50 44C50 24 32 15 11 17C13 37 28 48 50 44Z');
    fill('#4cd6a0', 'M50 35C49 13 66 4 90 7C88 28 72 40 50 35Z');
    line('#0b7a55', 2.4, 'M50 44C42 34 32 27 22 24M50 35C58 25 68 17 79 14');
    box(23, 62, 54, 12, 4, ORANGE);
    fill('#e86a22', 'M28 74H72L66 97H34Z');
  },
  night: ({ disc, erase, star }) => {
    disc(46, 52, 43, YELLOW);
    disc(26, 52, 6, '#e5a500');
    disc(38, 78, 5, '#e5a500');
    disc(24, 70, 3.5, '#e5a500');
    erase(() => disc(64, 38, 36, '#000'));
    star(68, 38, 13, WHITE);
    star(90, 14, 8, '#9db4ff');
    star(88, 62, 7, PINK);
    star(50, 22, 5.5, WHITE);
  },
  early: ({ disc, box, line, erase }) => {
    line(ORANGE, 5, 'M50 6V18M18 20L26 29M82 20L74 29M4 52H16M84 52H96');
    disc(50, 58, 27, RED);
    disc(50, 58, 19, ORANGE);
    erase(() => box(0, 63, 100, 40, 0, '#000'));
    box(8, 65, 84, 7, 3.5, BLUE);
    box(18, 77, 64, 7, 3.5, TEAL);
    box(31, 89, 38, 7, 3.5, BLUE);
  },
  weekend: ({ fill, line, oval, disc }) => {
    disc(82, 16, 11, YELLOW);
    oval(50, 92, 44, 8, '#ffd98a');
    line(NAVY, 4, 'M48 14L58 92');
    fill(RED, 'M4 50C4 24 24 8 46 7C70 6 90 22 94 44Z');
    fill(WHITE, 'M22 48.5C22 26 33 12 46 7C38 16 38 30 39 47.5Z');
    fill(WHITE, 'M58 46.300C60 28 56 14 46 7C62 12 76 26 77 45Z');
    disc(24, 84, 9, WHITE);
    fill(BLUE, 'M24 75A9 9 0 0 1 33 84H24Z');
    fill(PINK, 'M24 93A9 9 0 0 1 15 84H24Z');
  },
  office: ({ box, line, disc }) => {
    line(NAVY, 7, 'M36 28V16H64V28');
    box(6, 28, 88, 62, 9, '#8a4b2a');
    box(6, 28, 88, 30, 9, '#a85f38');
    box(6, 48, 88, 10, 0, '#a85f38');
    box(22, 28, 9, 62, 0, '#6d3519');
    box(69, 28, 9, 62, 0, '#6d3519');
    box(41, 50, 18, 16, 4, YELLOW);
    disc(50, 58, 3, NAVY);
  },
  devoted: ({ fill }) => {
    fill(RED, 'M50 92C18 68 4 50 4 32C4 16 16 7 28 7C38 7 46 13 50 21C54 13 62 7 72 7C84 7 96 16 96 32C96 50 82 68 50 92Z');
    fill('#ff8f93', 'M50 76C28 59 18 46 18 34C18 26 24 20 31 20C40 20 47 28 50 36C53 28 60 20 69 20C76 20 82 26 82 34C82 46 72 59 50 76Z');
    fill(WHITE, 'M50 60C39 51 33 45 33 39C33 35 36 32 39.5 32C44 32 48 36 50 41C52 36 56 32 60.5 32C64 32 67 35 67 39C67 45 61 51 50 60Z');
  },
  balanced: ({ fill, line, disc, box }) => {
    box(46, 14, 8, 74, 3, NAVY);
    box(24, 86, 52, 9, 4.5, NAVY);
    disc(50, 13, 8, YELLOW);
    line(NAVY, 5, 'M12 24H88');
    line(NAVY, 2.4, 'M14 25L4 56M14 25L28 56M86 25L72 56M86 25L96 56');
    fill(BLUE, 'M1 56H31C31 67 25 74 16 74S1 67 1 56Z');
    fill(TEAL, 'M69 56H99C99 67 93 74 84 74S69 67 69 56Z');
    fill('#7db4ff', 'M4 56Q10 50 16 55T28 56Z');
    fill('#8fe8f7', 'M72 56Q78 50 84 55T96 56Z');
  },
  volcano: ({ fill, disc }) => {
    fill('#ffb02e', 'M50 2L57 24L74 12L66 34H34L26 12L43 24Z');
    disc(24, 28, 5, RED);
    disc(80, 30, 4.5, ORANGE);
    disc(12, 44, 3.5, ORANGE);
    disc(90, 48, 3.5, RED);
    fill('#6b3fa0', 'M34 36H66L98 96H2Z');
    fill('#84569f', 'M34 36H50L44 96H2Z');
    fill(RED, 'M34 36H66L70 44L64 58L58 48L52 72L45 50L38 62L30 44Z');
    fill(ORANGE, 'M38 36H62L60 44L52 52L46 42L41 48Z');
  },
  rocket: ({ fill, disc, turn }) =>
    turn(50, 50, 0.6, () => {
      fill(ORANGE, 'M36 74Q50 118 64 74Z');
      fill(YELLOW, 'M42 74Q50 100 58 74Z');
      fill(BLUE, 'M32 46L14 70V84L34 72Z');
      fill(BLUE, 'M68 46L86 70V84L66 72Z');
      fill(WHITE, 'M50 -4C68 12 72 36 68 76H32C28 36 32 12 50 -4Z');
      fill(RED, 'M50 -4C59 4 64 13 67 24H33C36 13 41 4 50 -4Z');
      disc(50, 42, 10.5, NAVY);
      disc(50, 42, 7, '#7fd8ff');
      fill('#d9def0', 'M32 68H68L67.5 76H32.5Z');
    }),
  octopus: ({ disc, oval, line }) => {
    const skin = '#e0447c';
    line(
      skin,
      8,
      'M28 56C14 58 8 68 12 78C14 84 6 86 3 82M34 62C24 70 20 82 25 92C27 97 18 99 15 95M43 64C40 76 38 86 41 96M57 64C60 76 62 86 59 96M66 62C76 70 80 82 75 92C73 97 82 99 85 95M72 56C86 58 92 68 88 78C86 84 94 86 97 82',
    );
    oval(50, 34, 33, 31, skin);
    oval(50, 56, 26, 13, skin);
    oval(38, 18, 9, 6, '#f58db0', -0.5);
    disc(38, 42, 8.5, WHITE);
    disc(62, 42, 8.5, WHITE);
    disc(39.5, 43, 4.2, NAVY);
    disc(63.5, 43, 4.2, NAVY);
    line(NAVY, 2.6, 'M44 56Q50 61 56 56');
  },
  crusher: ({ star, box, turn }) => {
    star(32, 74, 31, YELLOW, 9, 0.62);
    star(32, 74, 19, WHITE, 9, 0.62);
    turn(50, 50, 0.72, () => {
      box(45.5, 26, 9, 74, 4, '#a85f38');
      box(22, 6, 56, 27, 5, NAVY);
      box(22, 6, 12, 27, 5, '#4a5070');
      box(66, 6, 12, 27, 5, '#4a5070');
    });
  },
  marathon: ({ fill, disc, star }) => {
    fill(BLUE, 'M20 2H42L58 44H38Z');
    fill(RED, 'M80 2H58L42 44H62Z');
    fill(WHITE, 'M28 2H34L51 44H45Z');
    disc(50, 66, 32, '#f0a400');
    disc(50, 66, 26, YELLOW);
    star(50, 66, 18, WHITE, 5, 0.45);
  },
  patient: ({ fill, disc, line }) => {
    fill('#f5b888', 'M4 88C4 82 10 80 18 80H66C76 80 78 72 78 60C78 50 84 46 90 48C98 50 98 62 94 74C90 88 80 92 66 92H8C5 92 4 90 4 88Z');
    line('#f5b888', 3.6, 'M86 50L80 34M92 50L97 35');
    disc(80, 32, 3.6, NAVY);
    disc(97, 33, 3.6, NAVY);
    disc(42, 50, 33, PURPLE);
    line('#cfc2ff', 6, 'M42 50C42 45 50 45 50 52C50 61 34 61 34 49C34 35 58 34 58 51C58 70 26 70 26 48C26 31 44 25 56 31');
  },
  throttle: ({ line, disc, fill, box }) => {
    line(GREEN, 13, 'M14.5 71A38 38 0 0 1 17 45');
    line('#a3d63c', 13, 'M22 36A38 38 0 0 1 39 26');
    line(YELLOW, 13, 'M50 24A38 38 0 0 1 69 29');
    line(RED, 13, 'M79 38A38 38 0 0 1 85.5 71');
    fill(WHITE, 'M46 56L78 74L52 67Z');
    line(WHITE, 6, 'M50 62L74 71');
    disc(50, 62, 9, WHITE);
    disc(50, 62, 4, RED);
    box(28, 84, 44, 9, 4.5, RED);
  },
  recycler: ({ turn, line, fill }) => {
    [
      [0, '#5eead4'] as const,
      [2.0944, '#ffc426'] as const,
      [4.1888, '#38bdf8'] as const,
    ].forEach(([angle, color]) =>
      turn(50, 54, angle, () => {
        line(color, 13, 'M27 26A36 36 0 0 1 66 22');
        fill(color, 'M64 5L90 32L58 41Z');
      }),
    );
  },
  thrifty: ({ oval, disc, box, fill, line }) => {
    fill('#f08aa8', 'M24 30L22 14L40 24Z');
    box(24, 74, 13, 20, 5, '#e8759a');
    box(62, 74, 13, 20, 5, '#e8759a');
    oval(50, 56, 40, 30, '#ff9dba');
    box(2, 48, 18, 20, 7, '#ffb7cd');
    disc(8, 58, 2.2, PINK);
    disc(14, 58, 2.2, PINK);
    disc(29, 46, 3.6, NAVY);
    line('#e8759a', 4.5, 'M89 48C97 46 98 38 92 36');
    box(42, 29, 22, 5, 2.5, '#b33d68');
    disc(53, 13, 12, '#f0a400');
    disc(53, 13, 8.5, YELLOW);
  },
  bookworm: ({ fill, line }) => {
    fill(BLUE, 'M2 26H98V88H2Z');
    fill(WHITE, 'M7 18C24 12 40 15 50 24V84C40 76 24 73 7 78Z');
    fill('#e8ecfa', 'M93 18C76 12 60 15 50 24V84C60 76 76 73 93 78Z');
    line('#9fb0d8', 3, 'M15 31C24 29 33 30 41 34M15 43C24 41 33 42 41 46M15 55C24 53 33 54 41 58M85 31C76 29 67 30 59 34M85 43C76 41 67 42 59 46');
    fill(RED, 'M70 14H81V56L75.5 50L70 56Z');
  },
  chatterbox: ({ box, fill, disc }) => {
    box(24, 4, 74, 48, 15, YELLOW);
    fill(YELLOW, 'M76 46H92L94 66Z');
    box(2, 38, 72, 46, 15, WHITE);
    fill(WHITE, 'M12 76H30L10 98Z');
    disc(21, 61, 5.5, BLUE);
    disc(38, 61, 5.5, BLUE);
    disc(55, 61, 5.5, BLUE);
  },
  toolsmith: ({ box, turn, disc, fill }) => {
    turn(26, 58, -1.05, () => {
      box(26, 51, 56, 13, 3, '#cfd6ea');
      fill('#cfd6ea', 'M80 51L94 57.5L80 64Z');
    });
    turn(26, 58, -0.5, () => {
      box(26, 52, 60, 11, 2, '#aab4d0');
      box(76, 48, 13, 19, 2, '#aab4d0');
    });
    box(4, 48, 92, 34, 17, RED);
    box(4, 65, 92, 17, 8.5, '#e0434a');
    disc(21, 65, 5, WHITE);
    disc(80, 65, 4, WHITE);
    box(46, 54, 8, 22, 1.5, WHITE);
    box(39, 61, 22, 8, 1.5, WHITE);
  },
  collector: ({ box, disc, fill, star }) => {
    const colors = [BLUE, YELLOW, PINK, GREEN, WHITE, RED, PURPLE, TEAL, ORANGE];
    for (let i = 0; i < 9; i++) box(2 + (i % 3) * 33, 2 + Math.floor(i / 3) * 33, 30, 30, 7, colors[i]);
    disc(17, 17, 9, WHITE);
    star(50, 17, 11, NAVY, 5, 0.45);
    box(74, 8, 18, 18, 3, WHITE);
    fill(WHITE, 'M17 39L27 58H7Z');
    star(50, 50, 13, RED);
    disc(83, 50, 9.5, WHITE);
    disc(83, 50, 4.5, RED);
    fill(WHITE, 'M17 73L27 83L17 93L7 83Z');
    box(41, 78, 18, 10, 5, WHITE);
    star(83, 83, 11, WHITE, 6, 0.5);
  },
  patron: ({ fill, star }) => {
    fill('#7dd8ff', 'M22 16H78L98 40H2Z');
    fill('#38b2f0', 'M2 40H98L50 94Z');
    fill('#c4efff', 'M22 16L34 40H2ZM78 16L66 40H98Z');
    fill('#eaf9ff', 'M50 16L66 40H34Z');
    fill('#5cc6f7', 'M34 40H66L50 94Z');
    star(88, 14, 11, YELLOW);
    star(10, 70, 8, YELLOW);
  },
  whale: ({ fill, disc, line }) => {
    line(WHITE, 4.5, 'M34 27V16M34 16C34 8 25 5 21 10M34 16C34 8 43 5 47 10');
    fill(
      BLUE,
      'M4 62C4 42 20 30 40 30C62 30 68 48 78 50C84 50 86 44 84 36C80 33 76 28 76 21C83 20 88 24 90 29C92 24 96 20 101 21C101 30 97 35 92 38C94 62 80 86 44 86C18 86 4 78 4 62Z',
    );
    fill('#dff1ff', 'M5 66C20 72 44 72 62 68C58 80 48 86 40 86C18 86 7 78 5 66Z');
    line('#a9cdf0', 2.2, 'M16 73L18 81M27 75L29 85M39 75L40 85M50 73L49 83');
    disc(24, 53, 4, NAVY);
    disc(25.2, 51.8, 1.3, WHITE);
  },
  chronicler: ({ box, turn, fill, line }) => {
    box(10, 8, 66, 86, 7, BLUE);
    box(20, 8, 56, 86, 5, WHITE);
    line('#b9c6e8', 3.6, 'M31 28H64M31 42H64M31 56H54');
    for (let i = 0; i < 5; i++) box(5, 17 + i * 16, 15, 5, 2.5, NAVY);
    turn(74, 58, 0.62, () => {
      box(68, 20, 14, 62, 1, YELLOW);
      box(68, 11, 14, 11, 3, RED);
      fill(CREAM, 'M68 82H82L75 98Z');
      fill(NAVY, 'M72.5 92H77.5L75 98Z');
    });
  },
};

export const HONOR_ART: Partial<Record<HonorId, (g: Context) => void>> = Object.fromEntries(
  Object.entries(ART).map(([id, paint]) => [id, (g: Context) => paint(pen(g))]),
);

export interface Honor {
  id: HonorId;
  background: string;
  ink: string;
  value: number;
  detail: string;
}

interface HonorRule {
  id: HonorId;
  background: string;
  ink: string;
  /** 返回理由里的数字；条件不满足或没有数据时为 null。 */
  earn: (review: Review) => number | null;
  detail?: (review: Review) => string;
  /** 一个称号都没拿到时用的宽松门槛，以及它与正式门槛的距离。 */
  near?: { measure: (review: Review) => number; from: number; to: number };
}

const percent = (share: number) => Math.round(share * 100);
const when = (condition: boolean, value: number) => (condition ? value : null);
/** 分母只算有钟点的请求，它可能比全年总数少最后一天的新请求。 */
export const hoursShare = ({ hourlyRequests }: Review, from: number, to: number) => sum(hourlyRequests.slice(from, to)) / Math.max(1, sum(hourlyRequests));
/** 时段和周末类至少要有一周的活跃日才算习惯。 */
const habitual = ({ activeDays }: Review) => activeDays >= 7;
const readRatio = ({ inputTokens, outputTokens }: Review) => (outputTokens > 0 ? inputTokens / outputTokens : 0);
const peakRatio = ({ dailyTokens, tokens, activeDays }: Review) => Math.max(...dailyTokens) / (tokens / Math.max(1, activeDays));
const recentRatio = ({ dailyTokens, tokens, days }: Review) => dailyTokens.slice(-30).reduce((sum, value) => sum + value, 0) / 30 / (tokens / days);
const leadShare = ({ models, tokens }: Review) => models[0].tokens / tokens;
const pricePerMillion = ({ cost, tokens }: Review) => (cost / tokens) * 1e6;

function thirdBrandShare({ models, tokens }: Review): number {
  const brands = new Map<string, number>();
  models.forEach(({ brand, tokens: used }) => { if (brand) brands.set(brand.logo.id, (brands.get(brand.logo.id) ?? 0) + used); });
  return ([...brands.values()].sort((left, right) => right - left)[2] ?? 0) / tokens;
}

/** 按稀有程度排列，第一个满足的是主称号，其余满足的也算拿到。 */
const RULES: readonly HonorRule[] = [
  { id: 'perpetual', background: YELLOW, ink: NAVY, earn: (review) => when(review.streakDays >= 60 && review.activeDays / review.days >= 0.9, review.streakDays) },
  { id: 'rookie', background: '#d3f5e2', ink: '#06382a', earn: ({ usedDays, activeDays }) => when(usedDays >= 7 && usedDays < 60 && activeDays === usedDays, usedDays) },
  { id: 'night', background: '#1b1449', ink: WHITE, earn: (review) => when(habitual(review) && hoursShare(review, 0, 6) >= 0.25, percent(hoursShare(review, 0, 6))) },
  { id: 'early', background: '#ffe9c7', ink: '#3a1c08', earn: (review) => when(habitual(review) && hoursShare(review, 5, 9) >= 0.18, percent(hoursShare(review, 5, 9))) },
  { id: 'weekend', background: '#19b9d6', ink: '#06303c', earn: (review) => when(habitual(review) && review.weekendShare >= 0.35, percent(review.weekendShare)) },
  { id: 'office', background: '#dfe8fa', ink: NAVY, earn: (review) => when(habitual(review) && hoursShare(review, 9, 18) >= 0.72 && review.weekendShare < 0.1, percent(hoursShare(review, 9, 18))) },
  { id: 'devoted', background: '#ffdce2', ink: '#4a0d1d', earn: (review) => when(habitual(review) && leadShare(review) >= 0.8, percent(leadShare(review))), detail: ({ models }) => models[0].name },
  { id: 'balanced', background: '#ffe7a8', ink: NAVY, earn: (review) => when(thirdBrandShare(review) >= 0.15, percent(thirdBrandShare(review))) },
  { id: 'volcano', background: '#2a1236', ink: WHITE, earn: (review) => when(review.days >= 30 && peakRatio(review) >= 6, peakRatio(review)), near: { measure: (review) => (review.days >= 30 && habitual(review) ? peakRatio(review) : 0), from: 4, to: 6 } },
  { id: 'rocket', background: '#10163a', ink: WHITE, earn: (review) => when(review.days >= 90 && recentRatio(review) >= 1.8, recentRatio(review)) },
  { id: 'octopus', background: '#8fe3ee', ink: '#0b2c3d', earn: ({ concurrency }) => when((concurrency?.peak ?? 0) >= 50, concurrency?.peak ?? 0), near: { measure: ({ concurrency }) => concurrency?.peak ?? 0, from: 15, to: 50 } },
  { id: 'crusher', background: '#cfc4ff', ink: '#1d1640', earn: ({ quota }) => when((quota?.emptyCycles ?? 0) >= 20, quota?.emptyCycles ?? 0) },
  { id: 'marathon', background: '#d5f5dc', ink: '#06382a', earn: ({ session }) => when((session?.requests ?? 0) >= 2000, session?.requests ?? 0), near: { measure: ({ session }) => session?.requests ?? 0, from: 500, to: 2000 } },
  { id: 'patient', background: '#e2f7a9', ink: '#22340a', earn: ({ longest }) => when((longest?.seconds ?? 0) >= 900, (longest?.seconds ?? 0) / 60), near: { measure: ({ longest }) => (longest?.seconds ?? 0) / 60, from: 8, to: 15 } },
  { id: 'throttle', background: '#2b1433', ink: WHITE, earn: ({ topEffortShare }) => when(topEffortShare >= 0.5, percent(topEffortShare)), near: { measure: ({ topEffortShare }) => percent(topEffortShare), from: 35, to: 50 } },
  { id: 'recycler', background: '#063843', ink: WHITE, earn: ({ cacheHit }) => when(cacheHit >= 0.95, percent(cacheHit)), near: { measure: ({ cacheHit }) => percent(cacheHit), from: 85, to: 95 } },
  { id: 'thrifty', background: '#ffe2d1', ink: '#4a1a10', earn: (review) => when(review.cost > 0 && !review.unpricedRequests && review.tokens >= 1e8 && pricePerMillion(review) < 0.3, pricePerMillion(review)) },
  { id: 'bookworm', background: '#ffe08a', ink: NAVY, earn: (review) => when(readRatio(review) >= 200, readRatio(review)), near: { measure: readRatio, from: 100, to: 200 } },
  { id: 'chatterbox', background: BLUE, ink: WHITE, earn: (review) => when(readRatio(review) > 0 && readRatio(review) < 20, review.outputTokens) },
  { id: 'toolsmith', background: '#2a2f45', ink: WHITE, earn: ({ clients }) => when((clients?.items.length ?? 0) >= 5, clients?.items.length ?? 0), near: { measure: ({ clients }) => clients?.items.length ?? 0, from: 3, to: 5 } },
  { id: 'collector', background: '#241a4d', ink: WHITE, earn: ({ models }) => when(models.length >= 20, models.length), near: { measure: ({ models }) => models.length, from: 8, to: 20 } },
  { id: 'patron', background: '#171d3a', ink: WHITE, earn: ({ cost }) => when(cost >= 1e4, cost) },
  { id: 'whale', background: '#ffd1b8', ink: '#2a1710', earn: ({ tokens }) => when(tokens >= 1e10, tokens), near: { measure: ({ tokens }) => tokens, from: 1e9, to: 1e10 } },
];

const CHRONICLER: HonorRule = { id: 'chronicler', background: '#fde3a0', ink: NAVY, earn: ({ usedDays }) => usedDays };
export const HONOR_COUNT = RULES.length + 1;

/** 数据补齐后显示哪个称号：自己换过的保留，没换过就用新的首选。 */
export const carryHonor = (shown: Honor | undefined, before: Honor[], earned: Honor[]): Honor => (
  (shown?.id !== before[0]?.id && earned.find(({ id }) => id === shown?.id)) || earned[0]
);

/** 至少返回一个称号；普通用户先放宽门槛取最突出的一个，仍没有才是记录者。 */
export function earnHonors(review: Review): Honor[] {
  const award = (rule: HonorRule, value: number): Honor => ({ id: rule.id, background: rule.background, ink: rule.ink, value, detail: rule.detail?.(review) ?? '' });
  const earned = RULES.flatMap((rule) => {
    const value = rule.earn(review);
    return value === null ? [] : [award(rule, value)];
  });
  if (earned.length) return earned;
  const closest = RULES.flatMap((rule) => {
    if (!rule.near) return [];
    const value = rule.near.measure(review);
    const progress = (value - rule.near.from) / (rule.near.to - rule.near.from);
    return progress >= 0 ? [{ rule, value, progress }] : [];
  }).sort((left, right) => right.progress - left.progress)[0];
  return [closest ? award(closest.rule, closest.value) : award(CHRONICLER, review.usedDays)];
}
