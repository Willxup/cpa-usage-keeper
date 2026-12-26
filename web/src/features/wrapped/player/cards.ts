import type { Review } from '../review';

/** 全年用量总是拆成这么多张卡片，用量再小画面也不会稀疏。 */
export const CARD_COUNT = 34_000;

/** 每张卡片代表的那一份用量；下标大致按时间排列。 */
export interface Cards {
  count: number;
  hour: Uint16Array;
  day: Uint16Array;
  model: Uint16Array;
  color: Uint8Array;
  /** 所在日子，0 到 1。 */
  dayRatio: Float32Array;
  /** 两组 0 到 1 的随机数。 */
  u: Float32Array;
  v: Float32Array;
}

export function dealCards({ activity, tokens, models, days }: Review): Cards {
  const cards: Cards = {
    count: CARD_COUNT, hour: new Uint16Array(CARD_COUNT), day: new Uint16Array(CARD_COUNT), model: new Uint16Array(CARD_COUNT), color: new Uint8Array(CARD_COUNT),
    dayRatio: new Float32Array(CARD_COUNT), u: new Float32Array(CARD_COUNT), v: new Float32Array(CARD_COUNT),
  };
  let state = 7;
  const random = () => (state = (state * 1664525 + 1013904223) >>> 0) / 4294967296;
  let [index, dealt] = [0, 0];
  activity.forEach(([hour, model, used], order) => {
    dealt += used;
    // 按累计用量取整，误差不会累积，最后一格补满。
    const end = order === activity.length - 1 ? CARD_COUNT : Math.round(dealt / tokens * CARD_COUNT);
    for (; index < end; index++) {
      const day = Math.floor(hour / 24);
      cards.hour[index] = hour;
      cards.day[index] = day;
      cards.model[index] = model;
      cards.color[index] = models[model].color;
      cards.dayRatio[index] = day / Math.max(1, days - 1);
      cards.u[index] = random();
      cards.v[index] = random();
    }
  });
  return cards;
}
