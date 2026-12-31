import { dollars, integer, titleLines, type CompactNumber, type HonorId, type PageId, type ReviewCopy } from '../copy';
import { PALETTE } from '../models';
import type { Review } from '../review';
import { MAX_PEARLS } from './artwork';
import { HONOR_COUNT, hoursShare, type Honor } from './honors';
import { html, type Markup } from './markup';
import type { SummaryTile } from './poster';
import type { Shapes, View } from './shapes';
import type { Flight, Shape, Vec3 } from './stage';

export interface Label {
  /** 决定样式和对齐方式。 */
  kind: string;
  at: Vec3;
  content: Markup;
}

/** 一幕：一个大数字加一句短话，配一个队形。 */
export interface Scene {
  id: 'cover' | PageId;
  /** 队形的缓存键；称号换一个就是另一个队形。 */
  key: string;
  background: string;
  ink: string;
  accent: string;
  /** 自动播放停留的秒数，0 表示停在这里。 */
  duration: number;
  flight: Flight;
  /** 文字在飞行进行到几成时出现。 */
  reveal: number;
  /** 飞行结束后按天点亮，秒。 */
  lighting?: number;
  shape: (shapes: Shapes) => Shape;
  content: () => Markup;
  /** shape 是这一幕自己生成的队形。 */
  labels?: (shape: Shape) => Label[];
}

export interface SceneContext {
  review: Review;
  copy: ReviewCopy;
  honors: Honor[];
  /** 当前选中的称号。 */
  honor: () => Honor;
  view: () => View;
  textFont: string;
  /** 品牌图标的图片地址，按 logo id 取。 */
  iconUrl: (id: string) => string | undefined;
  /** 称号一幕上方文字与下方按钮之间的空档。 */
  titleGap: () => { top: number; bottom: number };
  summaryShape: (shapes: Shapes) => Shape;
  summaryContent: () => Markup;
}

const percent = (share: number) => Math.round(share * 100);

// 多个工具同屏时，不能把少量请求舍成 0%，或把主工具显示成独占。
function toolShare(share: number) {
  const prefix = share > 0 && share < 0.01 ? '<' : share > 0.99 && share < 1 ? '>' : '';
  const value = prefix === '<' ? 1 : prefix === '>' ? 99 : share * 100;
  return { prefix, value, text: `${prefix}${integer(value)}%` };
}

const honorCopy = (copy: ReviewCopy, { id, value, detail }: Honor) => ({ name: copy.honors[id].name, why: copy.honors[id].why(value, detail) });
const FULL_ATTENDANCE: readonly HonorId[] = ['perpetual', 'rookie'];

/** 数字从 0 滚动到 value；读屏只读最终值。 */
const counter = (value: number, format: 'integer' | 'dollars' = 'integer') => html`<span data-count="${value}" data-format="${format}" aria-hidden="true">0</span><span class="kw-sr">${format === 'dollars' ? dollars(value) : integer(value)}</span>`;
const unit = (text: string) => html`<i>${text}</i>`;
const line = (text: string | false | Markup) => html`${text !== '' && html`<p class="kw-line kw-rise">${text}</p>`}`;
const compactLabel = ({ value, unit: suffix }: CompactNumber) => html`<b>${value}<small>${suffix}</small></b>`;

export function buildScenes(context: SceneContext): Scene[] {
  const { review, copy, honors, honor, view } = context;
  const compact = (value: number, spaced = copy.compact(value)) => (spaced.unit && copy.separator === '，' ? `${spaced.value} ${spaced.unit}` : spaced.value + spaced.unit);
  const join = (...parts: Array<string | false | null | undefined>) => parts.filter(Boolean).join(copy.separator);

  /** 大数字按字符数缩放，保证一行放得下。 */
  const hero = (place: 'top' | 'side', digits: number, number: Markup, caption: string, text: string | false | Markup = false) => html`<section class="kw-copy-block kw-${place}"><h2><span class="kw-reveal"><span class="kw-number" style="--digits:${Math.max(3, digits)}">${number}</span></span><span class="kw-caption kw-rise">${caption}</span></h2>${text && line(text)}</section>`;
  const width = (value: number, extra = 0) => { const text = integer(value); const marks = text.replace(/\d/g, '').length; return text.length - marks / 2 + extra; };
  const scenes: Scene[] = [];
  const add = (id: Scene['id'], colors: [background: string, ink: string, accent: string], duration: number, flight: [duration: number, spread: number, chaos: number], scene: Pick<Scene, 'content'> & Partial<Scene>) => {
    const base: Scene = {
      id, key: id, background: colors[0], ink: colors[1], accent: colors[2], duration, flight: { duration: flight[0], spread: flight[1], chaos: flight[2] }, reveal: 0.42,
      shape: (shapes) => (shapes[id as Exclude<Scene['id'], 'total' | 'title' | 'summary'>])(), content: scene.content,
    };
    // 保留 getter：称号一幕的颜色和队形随选中的称号变化。
    scenes.push(Object.defineProperties(base, Object.getOwnPropertyDescriptors(scene)));
  };
  // 标签的位置来自这一幕自己的队形。
  const anchored = <T extends Shape>(shape: (shapes: Shapes) => T, labels: (shape: T) => Label[]): Pick<Scene, 'shape' | 'labels'> => ({ shape, labels: (built) => labels(built as T) });
  const monthLabels = (x: (day: number) => number, y: number) => review.months.map(({ month, start }): Label => ({ kind: 'below month', at: [x(Math.min(review.days - 1, start + Math.min(14, (review.days - start) / 2))), y, 0], content: html`${copy.month(month)}` }));
  const hourTicks = (tick: (hour: number) => Vec3) => [0, 6, 12, 18].map((hour): Label => ({ kind: 'tick', at: tick(hour), content: html`${hour}` }));

  add('cover', ['#ffffff', '#14172a', '#14172a'], 0, [2, 0.5, 1], {
    content: () => html`<section class="kw-copy-block kw-cover"><h1><span class="kw-reveal"><span>${review.year}</span></span></h1>${line(copy.cover(copy.date(review.firstUsed), copy.date(review.to)))}<div class="kw-actions kw-rise"><button type="button" class="kw-button" data-action="start">${copy.controls.start}</button><button type="button" class="kw-button kw-quiet" data-action="startWithSound">${copy.controls.startWithSound}</button></div></section>`,
  });

  add('total', ['#10163a', '#ffffff', '#ffffff'], 6, [2.5, 0.7, 1.15], {
    reveal: 0.62, shape: (shapes) => shapes.total(copy.compact(review.tokens), context.textFont),
    content: () => html`<section class="kw-copy-block kw-total"><p class="kw-full kw-rise">${counter(review.tokens)}<small>Token</small></p>${line(copy.total(review.requests))}</section>`,
  });

  if (review.activeDays >= 7) {
    const { usedDays, streakDays, dailyTokens } = review;
    add('days', ['#dbe7ff', '#101a3d', '#2563eb'], 6.5, [2.4, 0.8, 0.75], {
      content: () => hero('top', width(usedDays), counter(usedDays), copy.days.caption(usedDays), streakDays >= 3 && (streakDays === review.activeDays && streakDays === usedDays ? copy.days.everyDay : copy.days.streak(streakDays))),
      ...anchored((shapes) => shapes.days(), ({ daily, x, top, baseline }) => {
        const busiest = dailyTokens.indexOf(Math.max(...dailyTokens));
        const date = new Date(Date.parse(review.from) + busiest * 86_400_000).toISOString();
        return [...(daily ? [{ kind: 'above pin', at: [x(busiest), top(busiest) + 0.02, 0] as Vec3, content: html`${compactLabel(copy.compact(dailyTokens[busiest]))}${copy.date(date)}` }] : []), ...monthLabels(x, baseline - 0.03)];
      }),
    });
  }

  if (review.activeDays >= 7 && review.hourlyRequests.length) {
    const night = hoursShare(review, 0, 6);
    add('hours', ['#1b1449', '#ffffff', '#ffd44a'], 6, [2.2, 0.7, 0.8], {
      content: () => hero('side', width(review.peakHour, 1.5), html`${counter(review.peakHour)}${unit(copy.hours.unit)}`, copy.hours.caption, night >= 0.05 ? copy.hours.night(percent(night)) : copy.hours.quiet),
      ...anchored((shapes) => shapes.hours(), ({ tick }) => hourTicks(tick)),
    });
  }

  if (review.reigns.length >= 2 && review.days >= 45) {
    const [lead] = review.models;
    add('lead', ['#ffffff', '#14172a', '#fb5a5a'], 6.5, [2.3, 0.8, 0.7], {
      content: () => hero('top', width(review.reigns.length - 1), counter(review.reigns.length - 1), copy.lead.caption(review.reigns.length - 1), copy.lead.line(lead.name, percent(lead.tokens / review.tokens))),
      ...anchored((shapes) => shapes.lead(), ({ band, edge }) => review.reigns.map(({ model, start, end }, index): Label => {
        const middle = (start + end) / 2;
        const { name, color } = review.models[model];
        if (view().portrait) return { kind: 'chip reign', at: band(middle, color), content: html`${name}` };
        const under = index % 2 === 1 && middle < review.days * 0.55;
        const [x, y, z] = edge(middle, under ? -1 : 1);
        return { kind: `${under ? 'below' : 'above'} reign`, at: [x, y + (under ? -0.05 : 0.05), z], content: html`${name}` };
      })),
    });
  }

  if (review.models.length >= 4) {
    const count = review.models.length;
    const newest = review.models.filter(({ tokens }) => tokens / review.tokens > 0.0005).sort((left, right) => right.firstDay.localeCompare(left.firstDay))[0];
    add('models', ['#101216', '#ffffff', '#ffd65a'], 6.5, [2.6, 0.8, 0.8], {
      content: () => hero('top', width(count), counter(count), copy.models.caption(count), newest.firstDay > review.from ? copy.models.newest(newest.name) : copy.models.line),
      ...anchored((shapes) => shapes.models(), ({ rows, x, baseline }) => {
        // 只标用得最多的几条，避开标题和彼此。
        const { portrait, aspect } = view();
        const kept: Label[] = [];
        [...rows].sort((left, right) => right.tokens - left.tokens).slice(0, 9).forEach(({ name, tokens, color, peak }) => {
          const at: Vec3 = [peak[0], peak[1] + 0.035, 0];
          const underTitle = at[0] / aspect < (portrait ? 0.8 : 0.04) && at[1] > (portrait ? 0.32 : 0.28);
          const crowded = kept.some((other) => Math.abs(other.at[0] - at[0]) < 0.44 && Math.abs(other.at[1] - at[1]) < 0.104);
          if (kept.length < (portrait ? 4 : 6) && tokens / review.tokens >= 0.008 && !underTitle && !crowded) kept.push({ kind: 'above ridge', at, content: html`<i style="--dot:${PALETTE[color]}"></i>${name}` });
        });
        return [...kept, ...monthLabels(x, baseline - 0.035)];
      }),
    });
  }

  if (review.clients && review.clients.items.length >= 2) {
    const { items, since } = review.clients;
    const lead = toolShare(items[0].share);
    const others = items.slice(1, 3).map(({ name, share }) => `${name} ${toolShare(share).text}`);
    add('tools', ['#ffe2d1', '#2a1710', '#14172a'], 6, [2.1, 0.6, 0.8], {
      content: () => hero('side', width(lead.value, 0.6 + lead.prefix.length), html`${lead.prefix}${counter(lead.value)}${unit('%')}`,
        copy.tools.caption(items[0].name), join(...others, since > review.firstUsed && copy.tools.since(copy.date(since)))),
      ...anchored((shapes) => shapes.tools(), ({ stickers }) => stickers.flatMap(({ client, at, side, tilt }): Label[] => {
        const size = side * view().height / 2;
        const url = context.iconUrl(client.brand!.logo.id);
        return url && size >= 18 ? [{ kind: 'icon', at, content: html`<img alt="" src="${url}" style="width:${Math.round(size * 0.54)}px;transform:rotate(${(-tilt * 57.3).toFixed(1)}deg)">` }] : [];
      })),
    });
  }

  const ratio = review.outputTokens > 0 ? review.inputTokens / review.outputTokens : 0;
  if (ratio >= 10) {
    add('reading', ['#d8effb', '#0b2c4d', '#0a6fc0'], 6.5, [2.4, 0.7, 0.7], {
      content: () => hero('top', width(ratio, 1), html`${counter(ratio)}${unit(':1')}`, copy.reading.caption, copy.reading.line(compact(review.inputTokens / review.requests))),
      ...anchored((shapes) => shapes.reading(), ({ tip, slope, body }) => [
        // 手机上冰山尖紧挨着文字和按钮，标签放到旁边。
        { ...(view().portrait || view().short ? { kind: 'beside', at: slope } : { kind: 'above pin', at: tip }), content: html`${compactLabel(copy.compact(review.outputTokens))}${copy.reading.written}` },
        { kind: 'deep', at: body, content: html`${compactLabel(copy.compact(review.inputTokens))}${copy.reading.read}` },
      ]),
    });
  }

  if (review.cacheHit >= 0.3) {
    const saving = review.cacheSaving > 1e4 ? Math.round(review.cacheSaving / 1e3) * 1e3 : review.cacheSaving;
    add('cache', ['#062a3a', '#eafffb', '#5eead4'], 6.5, [2.4, 0.6, 0.7], {
      content: () => hero('side', width(review.cacheHit * 100, 0.6), html`${counter(review.cacheHit * 100)}${unit('%')}`, copy.cache.caption, saving >= 1 && copy.cache.saved(dollars(saving))),
    });
  }

  if (review.cost >= 1) {
    const priced = review.months.filter(({ cost }) => cost > 0);
    const top = priced.reduce((best, month) => (month.cost > best.cost ? month : best), priced[0]);
    add('cost', ['#ece6ff', '#1d1640', '#1d1640'], 7, [2.4, 0.75, 0.75], {
      content: () => hero('top', width(review.cost, 1.8), html`${unit('≈')}${counter(review.cost, 'dollars')}`, '', join(copy.cost.line, review.unpricedRequests > 0 ? copy.cost.unpriced(review.unpricedRequests) : priced.length > 1 && copy.cost.topMonth(copy.month(top.month), dollars(top.cost)))),
      ...anchored((shapes) => shapes.cost(), ({ coins }) => coins.flatMap(({ name, brand, color, cost, at, radius }): Label[] => {
        const size = radius * view().height / 2;
        const url = brand && context.iconUrl(brand.logo.id);
        const text = Math.min(32, size * 0.215);
        const label = name || copy.cost.other;
        if (size < 15 || (!url && size < 21)) return [];
        // 小币只放图标，没有图标的写金额；大币图标、金额、名字都放得下。
        if (size < 46) return [{ kind: `coin ${color === 3 ? 'dark' : ''}`, at, content: url ? html`<img alt="" src="${url}" style="width:${Math.round(size * 0.95)}px">` : html`<b style="font-size:${(size * 0.47).toFixed(1)}px">${dollars(cost)}</b>` }];
        const named = size > 58 && label.length * text * 0.58 < size * 1.62;
        return [{ kind: `coin ${color === 3 ? 'dark' : ''}`, at, content: html`<div style="font-size:${text.toFixed(1)}px">${url && size > 62 && html`<img alt="" src="${url}" style="width:${Math.round(size * 0.48)}px">`}<b>${dollars(cost)}</b>${named && label}</div>` }];
      })),
    });
  }

  if (review.quota && review.quota.emptyCycles >= 3) {
    const { emptyCycles, fastestMinutes } = review.quota;
    add('quota', ['#ff8a75', '#3b0a14', '#3b0a14'], 7.5, [2.2, 0.7, 0.75], {
      content: () => hero('side', width(emptyCycles), counter(emptyCycles), copy.quota.caption(emptyCycles), html`${emptyCycles <= MAX_PEARLS && html`${copy.quota.pearl}<br>`}${fastestMinutes !== null && copy.quota.fastest(Math.round(fastestMinutes))}`),
    });
  }

  if (review.concurrency && review.concurrency.peak >= 10) {
    const { peak, at } = review.concurrency;
    const moment = `${copy.date(at)} ${at.slice(11, 16)}`;
    add('parallel', ['#2138f2', '#ffffff', '#ffd84d'], 6.5, [2, 0.5, 0.6], {
      content: () => hero('top', width(peak), counter(peak), copy.parallel.caption(peak), review.partialSince ? copy.parallel.since(copy.date(review.partialSince), moment) : moment),
    });
  }

  if (review.longest && review.longest.seconds >= 120) {
    const { at, model, outputTokens } = review.longest;
    const total = Math.round(review.longest.seconds);
    const [minutes, seconds] = [Math.floor(total / 60), total % 60];
    add('wait', ['#4d1d88', '#ffffff', '#ffd678'], 7.5, [2.3, 0.7, 0.8], {
      content: () => hero('side', width(minutes, seconds ? width(seconds) + 1.2 : 1.6), seconds ? html`${counter(minutes)}${unit(copy.wait.minutes)}${counter(seconds)}${unit(copy.wait.seconds)}` : html`${counter(minutes)}${unit(copy.wait.minutesOnly)}`, copy.wait.caption, join(review.partialSince && copy.wait.since(copy.date(review.partialSince)), copy.wait.line(copy.date(at), model), outputTokens >= 1000 && copy.wait.wrote(compact(outputTokens)))),
    });
  }

  if (review.session && review.session.requests >= 200 && review.session.daily.length >= 3) {
    const { requests, daily } = review.session;
    add('session', ['#c3f2db', '#06382a', '#0a7d58'], 6.5, [2.4, 0.7, 0.9], {
      content: () => hero('side', width(requests), counter(requests), copy.session.caption(requests), copy.session.line(daily.length)),
    });
  }

  add('rings', ['#0b0e1c', '#ffffff', '#fbbf24'], 8, [2.6, 0.7, 0.9], {
    lighting: 4,
    content: () => html`<section class="kw-copy-block kw-side kw-rings"><h2><span class="kw-reveal"><span>${copy.rings.title(review.year)}</span></span></h2>${line(copy.rings.line)}</section>`,
    ...anchored((shapes) => shapes.rings(), ({ tick }) => review.hourlyRequests.length ? hourTicks(tick) : []),
  });

  add('title', ['', '', ''], 8, [2.2, 0.6, 1], {
    get key() { return `title:${honor().id}`; },
    get background() { return honor().background; },
    get ink() { return honor().ink; },
    get accent() { return honor().ink; },
    reveal: 0.72, shape: (shapes) => shapes.title(honor().id, context.titleGap()),
    content: () => {
      const { name, why } = honorCopy(copy, honor());
      // 屏幕矮时排成一行，两行会挤掉图案或顶到上边。
      const lines = view().height < (view().portrait ? 700 : 560) ? [name] : titleLines(name);
      return html`<section class="kw-copy-block kw-side kw-title"><p class="kw-line kw-rise">${honor() === honors[0] ? copy.title.yours(review.year) : copy.title.also}</p><h2 data-fit="${lines.join('\n')}">${lines.map((part) => html`<span class="kw-reveal"><span>${part}</span></span>`)}</h2><p class="kw-line kw-rise">${why}</p>${honors.length > 1 && html`<div class="kw-chips kw-rise"><p>${copy.title.collected(HONOR_COUNT, honors.length)}</p>${honors.map((item) => html`<button type="button" data-honor="${item.id}" aria-pressed="${item === honor() ? 'true' : 'false'}">${copy.honors[item.id].name}</button>`)}</div>`}</section>`;
    },
  });

  add('summary', ['#ffffff', '#14172a', '#14172a'], 0, [2.8, 0.75, 1], { reveal: 0.62, shape: context.summaryShape, content: context.summaryContent });
  return scenes;
}

/** 总结页的色块：没有那一幕就没有那一块。分享图不带金额时，费用由下一块补上。 */
export function summaryTiles({ review, copy, honor }: SceneContext, scenes: readonly Scene[], withCost: boolean): SummaryTile[] {
  const { name, why } = honorCopy(copy, honor());
  const { summary } = copy;
  const tiles: SummaryTile[] = [];
  const add = (id: PageId, value: string, caption: string, extra: Partial<SummaryTile> = {}) => {
    const scene = scenes.find((item) => item.id === id);
    if (scene) tiles.push({ id, wide: false, value, caption, background: scene.background, ink: scene.ink, ...extra });
  };
  add('rings', name, summary.days(review.usedDays), { reason: !withCost && why.includes('$') ? undefined : why });
  add('total', 'Token', summary.requests(review.requests), { number: copy.compact(review.tokens) });
  const showStreak = review.streakDays >= 3 && !FULL_ATTENDANCE.includes(honor().id);
  const days = showStreak ? review.streakDays : review.activeDays;
  add('days', String(days), showStreak ? summary.streak(days) : summary.active(days), { wide: true });
  add('hours', summary.hour(review.peakHour), summary.busiest);
  add('lead', review.models[0].name, summary.lead, { wide: true, background: '#eef1f8' });
  if (withCost) add('cost', dollars(review.cost), summary.cost);
  add('cache', `${percent(review.cacheHit)}%`, summary.cache);
  if (review.clients?.items.length) add('tools', toolShare(review.clients.items[0].share).text, summary.tool(review.clients.items[0].name));
  if (review.concurrency) add('parallel', integer(review.concurrency.peak), copy.parallel.caption(review.concurrency.peak));
  if (review.quota) add('quota', integer(review.quota.emptyCycles), summary.quota(review.quota.emptyCycles));
  add('models', integer(review.models.length), copy.models.caption(review.models.length));
  add('reading', `${integer(review.inputTokens / Math.max(1, review.outputTokens))}:1`, copy.reading.caption, { background: '#2f8fdc', ink: '#ffffff' });
  return tiles;
}

