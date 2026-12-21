import styles from './RankingInsights.module.scss';

// 只在原模型行与详情标题之间移动。滚动容器外的行虽然有布局坐标，却不是可用的落点。
function visibleName(node: HTMLElement, model: string, viewportY?: number) {
  const name = node.querySelector<HTMLElement>(`.${styles.modelName}`);
  if (!name?.isConnected || name.title !== model) return;
  const rect = name.getBoundingClientRect();
  const clip = name.closest(`.${styles.modelScroll}`)?.getBoundingClientRect();
  if (!rect.width || !rect.height || (clip && (rect.top < clip.top || rect.bottom > clip.bottom))) return;
  // 进入详情时，标题可能仍在随页面滚入视口；返回行则必须在恢复后的视口内。
  if (viewportY !== undefined) {
    const delta = window.scrollY - viewportY;
    if (rect.top + delta < 0 || rect.bottom + delta > window.innerHeight) return;
  }
  return name;
}

// 按真实模型及 UTC 桶对应，只取独立色块。不从“其他”中虚构占比，也不连接缺失日期。
function segments(panel: HTMLElement, model: string) {
  const values = new Map<string, HTMLElement>();
  for (const el of panel.querySelectorAll<HTMLElement>(`.${styles.columns} i`)) {
    const day = el.parentElement?.dataset.bucket;
    if (day && el.dataset.model === model && parseFloat(el.style.height) > 0) values.set(day, el);
  }
  return values;
}

function position(el: HTMLElement, root: DOMRect, from: DOMRect, to = from, t = 0) {
  const mix = (a: number, b: number) => a + (b - a) * t;
  // 移动 WebKit 滚动时固定图层的可视原点不一定是 (0, 0)。
  el.style.transform = `translate3d(${mix(from.left, to.left) - root.left}px, ${mix(from.top, to.top) - root.top}px, 0)`;
  el.style.width = `${mix(from.width, to.width)}px`;
  el.style.height = `${mix(from.height, to.height)}px`;
}

// 两个视图仍按原顺序卸载、挂载。仅保留名称和色块的临时副本，不复制交互控件或接管滚动。
export function startModelFlight(panel: HTMLElement, source: HTMLElement, model: string, withBars: boolean) {
  const name = visibleName(source, model, window.scrollY);
  if (!name) return;
  const origin = name.getBoundingClientRect();
  const font = parseFloat(getComputedStyle(name).fontSize);
  const layer = document.createElement('div');
  layer.className = styles.flight;
  layer.setAttribute('aria-hidden', 'true');
  const label = name.cloneNode(true) as HTMLElement;
  label.style.fontSize = `${font}px`;
  const parts = withBars ? Array.from(segments(panel, model), ([day, el]) => ({ day, el, rect: el.getBoundingClientRect() })) : [];
  const hasBars = parts.some(({ rect }) => rect.bottom > 0 && rect.top < window.innerHeight);
  const bars = hasBars ? parts.map(({ day, el, rect }) => {
    const copy = document.createElement('i');
    copy.style.backgroundColor = el.style.backgroundColor;
    if (!el.parentElement?.nextElementSibling) copy.dataset.live = '';
    layer.append(copy);
    return { day, el, copy, rect };
  }) : [];
  layer.append(label);
  panel.append(layer);

  const controller = new AbortController();
  const hidden = new Set<HTMLElement>();
  function hide(el: HTMLElement) {
    el.dataset.inFlight = '';
    hidden.add(el);
  }
  hide(name);
  bars.forEach(bar => hide(bar.el));
  let frame: number;
  function cancel() {
    if (controller.signal.aborted) return;
    controller.abort();
    cancelAnimationFrame(frame);
    hidden.forEach(el => { delete el.dataset.inFlight; });
    hidden.clear();
    bars.length = 0;
    layer.remove();
  }
  for (const event of ['wheel', 'touchstart', 'pointerdown', 'keydown', 'resize']) {
    window.addEventListener(event, cancel, { capture: true, passive: true, signal: controller.signal });
  }

  // 淡出时保留选中名称，色块则跟随旧图表滚动。新视图布局完成后再确定真正的落点。
  function followChart() {
    const root = layer.getBoundingClientRect();
    for (const bar of bars) bar.rect = bar.el.getBoundingClientRect();
    position(label, root, origin);
    for (const bar of bars) position(bar.copy, root, bar.rect);
    frame = requestAnimationFrame(followChart);
  }
  followChart();

  function land(destination?: HTMLElement, restoreY?: number) {
    cancelAnimationFrame(frame);
    const target = destination && visibleName(destination, model, restoreY);
    if (!target || controller.signal.aborted) return cancel();
    hide(target);
    const toFont = parseFloat(getComputedStyle(target).fontSize);
    const next = bars.length ? segments(panel, model) : new Map<string, HTMLElement>();
    const matches = bars.flatMap(bar => {
      const end = next.get(bar.day);
      if (!end) { bar.copy.remove(); return []; }
      hide(end);
      return [{ ...bar, end }];
    });
    // 等色块接近目标图表后再显现新内容，避免移动中的柱条压在可读文字上。
    const view = target.closest<HTMLElement>(`.${styles.detail}, .${styles.listView}`);
    if (view && matches.length) {
      view.dataset.arriving = '';
      controller.signal.addEventListener('abort', () => { delete view.dataset.arriving; });
    }
    let last = performance.now();
    let elapsed = 0;
    function tick(now: number) {
      if (!target?.isConnected || target.title !== model) return cancel();
      // 与页面定位一致，慢帧时不让副本一步跳到尚未滚入视口的目标。
      elapsed += Math.max(0, Math.min(60, now - last));
      last = now;
      const p = Math.min(1, elapsed / 350);
      const t = p * p * (3 - 2 * p);
      // 页面仍在定位，且详情可能吸顶；每帧先读后写，不使用预估的页面位移。
      const root = layer.getBoundingClientRect();
      const rect = target.getBoundingClientRect();
      const ends = matches.map(bar => bar.end.getBoundingClientRect());
      position(label, root, origin, rect, t);
      label.style.fontSize = `${font + (toFont - font) * t}px`;
      const b = Math.min(1, p / .72);
      matches.forEach((bar, i) => position(bar.copy, root, bar.rect, ends[i], b * b * (3 - 2 * b)));
      if (p < 1) frame = requestAnimationFrame(tick);
      else cancel();
    }
    frame = requestAnimationFrame(tick);
  }
  return { land, cancel, hasBars };
}
