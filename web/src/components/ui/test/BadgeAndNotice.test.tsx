// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { Badge, CountBadge, EmptyState, InlineNotice } from '..';
import badgeStyles from '../Badge.module.scss';
import emptyStyles from '../EmptyState.module.scss';
import noticeStyles from '../InlineNotice.module.scss';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const readUiStyle = (fileName: string) =>
  readFileSync(resolve(process.cwd(), 'src/components/ui', fileName), 'utf8');

describe('Badge, CountBadge, InlineNotice, and EmptyState', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders semantic Badge variants and sizes', async () => {
    await act(async () => {
      root.render(
        <div>
          <Badge>Default</Badge>
          <Badge variant="success">Healthy</Badge>
          <Badge variant="warning" size="md">
            Expiring
          </Badge>
          <Badge variant="danger">Failed</Badge>
          <Badge variant="info">Synced</Badge>
        </div>,
      );
    });

    const badges = container.querySelectorAll<HTMLSpanElement>(`.${badgeStyles.badge}`);
    expect(badges).toHaveLength(5);
    expect(badges[0].classList.contains(badgeStyles.neutral)).toBe(true);
    expect(badges[0].classList.contains(badgeStyles.sm)).toBe(true);
    expect(badges[1].classList.contains(badgeStyles.success)).toBe(true);
    expect(badges[2].classList.contains(badgeStyles.warning)).toBe(true);
    expect(badges[2].classList.contains(badgeStyles.md)).toBe(true);
    expect(badges[3].classList.contains(badgeStyles.danger)).toBe(true);
    expect(badges[4].classList.contains(badgeStyles.info)).toBe(true);
  });

  it('renders CountBadge with capsule styling and active state', async () => {
    await act(async () => {
      root.render(
        <div>
          <CountBadge>12</CountBadge>
          <CountBadge active>34</CountBadge>
        </div>,
      );
    });

    const counts = container.querySelectorAll<HTMLSpanElement>(`.${badgeStyles.countBadge}`);
    expect(counts).toHaveLength(2);
    expect(counts[0].textContent).toBe('12');
    expect(counts[0].classList.contains(badgeStyles.countBadgeActive)).toBe(false);
    expect(counts[1].textContent).toBe('34');
    expect(counts[1].classList.contains(badgeStyles.countBadgeActive)).toBe(true);

    const badgeSource = readUiStyle('Badge.module.scss');
    expect(badgeSource).toMatch(/\.countBadge\s*\{[\s\S]*border-radius:\s*var\(--keeper-radius-pill\);/);
    expect(badgeSource).toMatch(/\.countBadge\s*\{[\s\S]*background:\s*var\(--count-badge-bg\);/);
    expect(badgeSource).toMatch(/\.countBadge\s*\{[\s\S]*color:\s*var\(--count-badge-text\);/);
  });

  it('renders InlineNotice variants with distinct amber warning tokens and optional action', async () => {
    await act(async () => {
      root.render(
        <div>
          <InlineNotice variant="info">Informational copy</InlineNotice>
          <InlineNotice variant="warning" action={<button type="button">Retry</button>}>
            Warning copy
          </InlineNotice>
          <InlineNotice variant="danger">Error copy</InlineNotice>
          <InlineNotice variant="success" role="region">
            Success copy
          </InlineNotice>
        </div>,
      );
    });

    const notices = container.querySelectorAll<HTMLDivElement>(`.${noticeStyles.notice}`);
    expect(notices).toHaveLength(4);
    expect(notices[0].getAttribute('role')).toBe('status');
    expect(notices[1].getAttribute('role')).toBe('status');
    expect(notices[1].classList.contains(noticeStyles.warning)).toBe(true);
    expect(notices[1].querySelector('button')?.textContent).toBe('Retry');
    expect(notices[2].getAttribute('role')).toBe('alert');
    expect(notices[2].classList.contains(noticeStyles.danger)).toBe(true);
    expect(notices[3].getAttribute('role')).toBe('region');

    const noticeSource = readUiStyle('InlineNotice.module.scss');
    expect(noticeSource).toMatch(/\.warning\s*\{[\s\S]*var\(--keeper-notice-warning-bg\)/);
    expect(noticeSource).toMatch(/\.warning\s*\{[\s\S]*var\(--keeper-notice-warning-border\)/);
    expect(noticeSource).toMatch(/\.warning\s*\{[\s\S]*var\(--keeper-notice-warning-text\)/);
    expect(noticeSource).toMatch(/\.danger\s*\{[\s\S]*var\(--failure-badge-bg\)/);
  });

  it('preserves default card EmptyState and supports borderless plain and compact variants', async () => {
    await act(async () => {
      root.render(
        <div>
          <EmptyState title="No events" description="Try another filter" action={<button type="button">Reset</button>} />
          <EmptyState variant="plain" compact title="No matches" action={<button type="button">Clear</button>} />
        </div>,
      );
    });

    const states = container.querySelectorAll<HTMLDivElement>(`.${emptyStyles.root}`);
    expect(states).toHaveLength(2);

    const [cardState, plainState] = states;
    expect(cardState.classList.contains('empty-state')).toBe(true);
    expect(cardState.classList.contains(emptyStyles.card)).toBe(true);
    expect(cardState.querySelector('.empty-icon svg')).not.toBeNull();
    expect(cardState.querySelector('.empty-title')?.textContent).toBe('No events');
    expect(cardState.querySelector('.empty-desc')?.textContent).toBe('Try another filter');
    expect(cardState.querySelector('.empty-action button')?.textContent).toBe('Reset');

    expect(plainState.classList.contains('empty-state')).toBe(false);
    expect(plainState.classList.contains(emptyStyles.plain)).toBe(true);
    expect(plainState.classList.contains(emptyStyles.compact)).toBe(true);
    expect(plainState.querySelector('svg')).toBeNull();
    expect(plainState.textContent).toContain('No matches');
    expect(plainState.querySelector('button')?.textContent).toBe('Clear');
  });
});
