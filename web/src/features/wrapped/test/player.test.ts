// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REVIEW_COPY } from '../copy';
import { createPlayer, type Player } from '../player/player';
import { buildReview } from '../review';
import { highlights, localWeek, summary } from './fixtures';

// 用空壳替代显卡、图形和声音，保留真实的换幕和播放流程。
const { go, swell, playYear } = vi.hoisted(() => ({ go: vi.fn(), swell: vi.fn(), playYear: vi.fn() }));
const shape = () => ({ motion: [0, 0, 0, 0], center: [0, 0, 0], tick: () => [0, 0, 0] });
const stage = {
  width: 390, height: 844, aspect: 390 / 844, landed: false, shape: null, scan: -1,
  resize() {}, upload() {}, uploaded: () => true, release() {}, go, frame() {}, project: () => [0, 0], destroy() {},
};
vi.mock('../player/stage', async (original) => ({
  ...await original<object>(),
  createStage: () => stage,
}));
vi.mock('../player/shapes', () => ({ createShapes: () => new Proxy({}, { get: () => shape }) }));
vi.mock('../player/icons', () => ({ loadIcons: async () => new Map() }));
vi.mock('../player/sketches', () => ({ paintSketches: () => new Map() }));
vi.mock('../player/soundtrack', () => ({ createSoundtrack: () => ({
  async enable() {}, disable() {}, scene() {}, whoosh() {}, swell, playYear, stopYear() {}, destroy() {},
}) }));

let player: Player;
let root: HTMLElement;
// 每天用量一样，避免“火山”这类看峰值的称号干扰。
const review = (extra: ReturnType<typeof highlights> | null) => buildReview(summary({ activity: Array.from({ length: 40 }, (_, day) => [day * 24, 0, 25]) }), extra);
const scene = () => root.dataset.scene;
const open = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
const honor = () => root.querySelector<HTMLElement>('.kw-copy-block:not(.kw-leaving) [data-honor][aria-pressed=true]')?.dataset.honor;
const gesture = (from: number, to: number) => {
  const target = root.querySelector('.kw-stage')!;
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: from, clientY: 400 }));
  target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: to, clientY: 400 }));
};

beforeEach(async () => {
  vi.useFakeTimers();
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  vi.stubGlobal('ResizeObserver', class { constructor(private notify: () => void) {} observe() { this.notify(); } disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement) {
    return { canvas: this, measureText: () => ({ width: 100 }), getImageData: () => ({}) } as unknown as RenderingContext;
  });
  // 和真实页面一样放在弹窗里。
  document.body.innerHTML = '<dialog open><div></div></dialog>';
  root = document.querySelector('dialog > div')!;
  Object.defineProperties(root, { clientWidth: { value: 390 }, clientHeight: { value: 844 } });
  player = createPlayer(root, { review: review(null), copy: REVIEW_COPY.zh, onClose: () => {} });
  await vi.waitFor(() => expect(go).toHaveBeenCalled());
});
afterEach(() => {
  player.destroy();
  vi.useRealTimers();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('turns pages by swiping and tapping inside the dialog', () => {
  gesture(300, 60);
  expect(scene()).toBe('total');
  gesture(300, 300);
  expect(scene()).toBe('days');
  gesture(60, 300);
  expect(scene()).toBe('total');
});

it('keeps the score running on the rings and reserves the separate performance for Listen', async () => {
  open('[data-action=sound]');
  open('[data-jump=rings]');
  await vi.advanceTimersByTimeAsync(3200);
  expect(playYear).not.toHaveBeenCalled();
  expect(swell).toHaveBeenCalledWith(review(null).dailyTokens, expect.any(Number));

  open('[data-jump=summary]');
  await vi.advanceTimersByTimeAsync(3200);
  expect(playYear).not.toHaveBeenCalled();
  open('[data-action=listen]');
  await vi.advanceTimersByTimeAsync(0);
  expect(playYear).toHaveBeenCalledWith(review(null).dailyTokens, expect.any(Number));
});

it('lights the rings in four seconds and holds the full picture before advancing', async () => {
  open('[data-jump=rings]');
  open('[data-action=play]');
  // 飞行约 2.7 秒后开始点亮，再过 2 秒应到半径中点。
  await vi.advanceTimersByTimeAsync(4700);
  expect(stage.scan).toBeCloseTo(0.5, 1);
  await vi.advanceTimersByTimeAsync(2100);
  expect(stage.scan).toBe(1);
  await vi.advanceTimersByTimeAsync(1000);
  expect(scene()).toBe('rings');
  await vi.advanceTimersByTimeAsync(400);
  expect(scene()).toBe('title');
});

it('refreshes the rings in place when local hours arrive during playback', async () => {
  const { daily, local } = localWeek();
  player.destroy();
  go.mockClear();
  player = createPlayer(root, { review: buildReview(daily, null), copy: REVIEW_COPY.zh, onClose: () => {} });
  await vi.waitFor(() => expect(go).toHaveBeenCalled());
  open('[data-jump=rings]');
  open('[data-action=play]');
  await vi.advanceTimersByTimeAsync(4700);
  expect(root.querySelector('[data-jump=hours]')).toBeNull();
  const original = go.mock.lastCall![0];
  player.update(buildReview(daily, highlights({ local_hours: local })));
  await vi.advanceTimersByTimeAsync(100);
  expect(root.querySelector('[data-jump=hours]')).not.toBeNull();
  expect(go.mock.lastCall![0]).not.toBe(original);
  expect(stage.scan).toBeCloseTo(0.525, 1);
  await vi.advanceTimersByTimeAsync(3400);
  expect(scene()).toBe('title');
});

it('shows the best title once highlights arrive, unless the viewer picked another', async () => {
  player.update(review(highlights()));
  open('[data-jump=title]');
  await vi.waitFor(() => expect(honor()).toBe('octopus'));
  open('[data-honor=chatterbox]');
  await vi.waitFor(() => expect(honor()).toBe('chatterbox'));
  go.mockClear();
  player.update(review(highlights()));
  await vi.waitFor(() => expect(go).toHaveBeenCalled());
  await vi.waitFor(() => expect(honor()).toBe('chatterbox'));
});
