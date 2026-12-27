// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createSoundtrack } from '../player/soundtrack';

const resume = vi.fn(async () => {});
const audioSession = { type: 'auto' };

beforeEach(() => {
  vi.stubGlobal('AudioContext', class { resume = resume; suspend = async () => {}; close = async () => {}; });
  // 录音一直没下载完，也要在点按的当下就启动。
  vi.stubGlobal('fetch', () => new Promise(() => {}));
  Object.defineProperty(navigator, 'audioSession', { configurable: true, value: audioSession });
});
afterEach(() => {
  vi.unstubAllGlobals();
  resume.mockClear();
});

it('starts audio within the tap, before the recordings arrive', () => {
  const soundtrack = createSoundtrack();
  expect(resume).not.toHaveBeenCalled();
  void soundtrack.enable();
  expect(resume).toHaveBeenCalledTimes(1);
  soundtrack.destroy();
});

it('plays as media only while sound is on', () => {
  const soundtrack = createSoundtrack();
  void soundtrack.enable();
  expect(audioSession.type).toBe('playback');
  soundtrack.disable();
  expect(audioSession.type).toBe('auto');
  void soundtrack.enable();
  soundtrack.destroy();
  expect(audioSession.type).toBe('auto');
});
