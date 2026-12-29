import { beforeEach, describe, expect, it } from 'vitest';
import { MAX_TOASTS, notify, useNotificationStore } from '../useNotificationStore';

const messages = () => useNotificationStore.getState().toasts.map((toast) => toast.message);

describe('useNotificationStore', () => {
  beforeEach(() => useNotificationStore.getState().clear());

  it('puts the newest toast first and drops the oldest beyond the limit', () => {
    for (let index = 0; index <= MAX_TOASTS; index += 1) notify.info(`toast ${index}`);
    expect(messages()).toEqual(['toast 3', 'toast 2', 'toast 1']);
  });

  it('replaces a repeated toast with a new entry so its timer restarts', () => {
    notify.error('Export failed');
    const [first] = useNotificationStore.getState().toasts;
    notify.success('Alias saved');
    notify.error('Export failed');

    const { toasts } = useNotificationStore.getState();
    expect(messages()).toEqual(['Export failed', 'Alias saved']);
    expect(toasts[0].id).not.toBe(first.id);
  });

  it('keeps the same text apart when the kind differs and merges by an explicit key', () => {
    notify.success('Refresh');
    notify.error('Refresh');
    expect(useNotificationStore.getState().toasts.map((toast) => toast.kind)).toEqual(['error', 'success']);

    notify.info('Downloading', { key: 'download' });
    notify.success('Downloaded', { key: 'download' });
    expect(messages()).toEqual(['Downloaded', 'Refresh', 'Refresh']);
  });

  it('ignores empty messages and dismisses only the requested toast', () => {
    notify.show('warning', '');
    notify.show('warning', 'Saved, but the list is outdated');
    notify.success('Alias saved');
    useNotificationStore.getState().dismiss(useNotificationStore.getState().toasts[1].id);
    expect(messages()).toEqual(['Alias saved']);
  });
});
