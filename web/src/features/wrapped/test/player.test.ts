// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { REVIEW_COPY } from '../copy';
import { createPlayer, type Player } from '../player/player';
import { buildReview } from '../review';
import { highlights, summary } from './fixtures';

// 显卡、图形和声音换成空壳，只验证手势落在哪一幕。
const go = vi.hoisted(() => vi.fn());
const shape = () => ({ motion: [0, 0, 0, 0], center: [0, 0, 0] });
vi.mock('../player/stage', async (original) => ({
  ...await original<object>(),
  createStage: () => ({ width: 390, height: 844, aspect: 390 / 844, landed: false, shape: null, resize() {}, upload() {}, uploaded: () => true, release() {}, go, frame() {}, project: () => [0, 0], destroy() {} }),
}));
vi.mock('../player/shapes', () => ({ createShapes: () => new Proxy({}, { get: () => shape }) }));
vi.mock('../player/icons', () => ({ loadIcons: async () => new Map() }));
vi.mock('../player/soundtrack', () => ({ createSoundtrack: () => new Proxy({}, { get: () => () => undefined }) }));

let player: Player;
let root: HTMLElement;
// 每天用量一样，避免“火山”这类看峰值的称号干扰。
const review = (extra: ReturnType<typeof highlights> | null) => buildReview(summary({ activity: Array.from({ length: 40 }, (_, day) => [day * 24, 0, 25]) }), extra);
const scene = () => root.dataset.scene;
const honor = () => root.querySelector<HTMLElement>('.kw-copy-block:not(.kw-leaving) [data-honor][aria-pressed=true]')?.dataset.honor;
const gesture = (from: number, to: number) => {
  const target = root.querySelector('.kw-stage')!;
  target.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType: 'touch', clientX: from, clientY: 400 }));
  target.dispatchEvent(new PointerEvent('pointerup', { bubbles: true, pointerType: 'touch', clientX: to, clientY: 400 }));
};

beforeEach(async () => {
  Object.defineProperty(document, 'fonts', { configurable: true, value: { load: async () => [] } });
  vi.stubGlobal('ResizeObserver', class { constructor(private notify: () => void) {} observe() { this.notify(); } disconnect() {} });
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ measureText: () => ({ width: 100 }) } as unknown as RenderingContext);
  // 和真实页面一样放在全屏对话框里。
  document.body.innerHTML = '<dialog open><div></div></dialog>';
  root = document.querySelector('dialog > div')!;
  Object.defineProperties(root, { clientWidth: { value: 390 }, clientHeight: { value: 844 } });
  player = createPlayer(root, { review: review(null), copy: REVIEW_COPY.zh, onClose: () => {} });
  await vi.waitFor(() => expect(go).toHaveBeenCalled());
});
afterEach(() => {
  player.destroy();
  go.mockClear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it('turns pages by swiping and tapping inside the full-screen dialog', () => {
  gesture(300, 60);
  expect(scene()).toBe('total');
  gesture(300, 300);
  expect(scene()).toBe('days');
  gesture(60, 300);
  expect(scene()).toBe('total');
});

it('shows the best title once highlights arrive, unless the viewer picked another', async () => {
  const open = (selector: string) => root.querySelector<HTMLElement>(selector)!.click();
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
