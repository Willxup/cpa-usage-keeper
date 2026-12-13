// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '@/i18n';
import { RankingClientBadges, resolveRankingClients, type RankingTooltipController } from '../RankingClientBadges';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host: HTMLDivElement;
let root: Root;

beforeEach(async () => {
  await i18n.changeLanguage('en');
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  await i18n.changeLanguage('en');
});

describe('RankingClientBadges', () => {
  it('maps whitelisted clients and aliases in server order, deduplicates entities, trims whitespace, and ignores null or dirty elements', () => {
    expect(resolveRankingClients(undefined)).toEqual([]);
    expect(resolveRankingClients(null)).toEqual([]);
    expect(resolveRankingClients([])).toEqual([]);
    expect(resolveRankingClients(['unknown-client', '', '   ', 'toString', 'constructor'])).toEqual([]);
    expect(resolveRankingClients([null, undefined, 42, {}, ['keeper']])).toEqual([]);

    expect(
      resolveRankingClients([
        ' keeper ',
        '   ',
        null,
        undefined,
        123,
        {},
        'unknown',
        '  ECPA\t',
        'cpa-usage-keeper',
        '\nOH-MY-CPA ',
        'easy-cliproxyapi',
        'oh-my-cpa',
      ]),
    ).toEqual([
      { id: 'keeper', name: 'Keeper' },
      { id: 'easy-cliproxyapi', name: 'EasyCLIProxyAPI' },
      { id: 'oh-my-cpa', name: 'Oh-My-CPA' },
    ]);
  });

  it('renders nothing when reporting_clients is missing, null, empty, or contains only unknown or dirty elements', async () => {
    for (const clients of [undefined, null, [], ['   ', 'unknown', 'custom-agent', null, 42]]) {
      await act(async () => root.render(<RankingClientBadges clients={clients} />));
      expect(host.innerHTML).toBe('');
      expect(host.querySelector('[data-ranking-clients]')).toBeNull();
    }
  });

  it('renders pure 12x12 marks for Keeper, EasyCLIProxyAPI, and Oh-My-CPA with accessible short names', async () => {
    await act(async () => {
      root.render(
        <RankingClientBadges
          clients={['cpa-usage-keeper', 'ecpa', 'oh-my-cpa', 'keeper', 'ignored']}
        />,
      );
    });

    const list = host.querySelector<HTMLElement>('[data-ranking-clients]');
    expect(list).not.toBeNull();
    expect(list?.getAttribute('role')).toBe('list');
    expect(list?.getAttribute('aria-label')).toBe('Reporting clients');

    const items = Array.from(list!.querySelectorAll<HTMLElement>('[role="listitem"]'));
    expect(items).toHaveLength(3);

    const marks = Array.from(list!.querySelectorAll<HTMLElement>('[data-ranking-client]'));
    expect(marks.map((el) => el.getAttribute('data-ranking-client'))).toEqual([
      'keeper',
      'easy-cliproxyapi',
      'oh-my-cpa',
    ]);
    expect(marks.map((el) => el.getAttribute('role'))).toEqual(['img', 'img', 'img']);
    expect(marks.map((el) => el.getAttribute('tabindex'))).toEqual(['0', '0', '0']);
    expect(marks.map((el) => el.getAttribute('aria-label'))).toEqual([
      'Keeper',
      'EasyCLIProxyAPI',
      'Oh-My-CPA',
    ]);

    const keeperSvg = marks[0]!.querySelector('svg');
    expect(keeperSvg?.getAttribute('viewBox')).toBe('13.5 -3.2 168 168');
    expect(keeperSvg?.getAttribute('width')).toBe('12');
    expect(keeperSvg?.getAttribute('height')).toBe('12');
    expect(keeperSvg?.getAttribute('aria-hidden')).toBe('true');
    expect(keeperSvg?.querySelector('g')?.getAttribute('transform')).toBe('translate(12 20)');
    expect(keeperSvg?.querySelectorAll('rect')).toHaveLength(6);

    const ecpaImg = marks[1]!.querySelector('img');
    expect(ecpaImg).not.toBeNull();
    expect(ecpaImg?.getAttribute('width')).toBe('11');
    expect(ecpaImg?.getAttribute('height')).toBe('11');
    expect(ecpaImg?.getAttribute('alt')).toBe('');
    expect(ecpaImg?.getAttribute('aria-hidden')).toBe('true');
    expect(ecpaImg?.getAttribute('src')).toBeTruthy();

    const omcSvg = marks[2]!.querySelector('svg');
    expect(omcSvg?.getAttribute('viewBox')).toBe('2 2 60 60');
    expect(omcSvg?.getAttribute('width')).toBe('12');
    expect(omcSvg?.getAttribute('height')).toBe('12');
    expect(omcSvg?.getAttribute('aria-hidden')).toBe('true');
    expect(omcSvg?.querySelectorAll('path')).toHaveLength(2);
  });

  it('localizes list label and tooltip reported_via_client copy in Simplified and Traditional Chinese without duplicating mark aria-label', async () => {
    const createMockTooltip = (activeKey: string | null = null): RankingTooltipController => ({
      tooltipId: 'ranking-client-tip',
      activeKey,
      showOnMouseEnter: vi.fn(),
      hideOnMouseLeave: vi.fn(),
      showOnFocus: vi.fn(),
      hideOnBlur: vi.fn(),
      dismiss: vi.fn(),
    });

    const zhTooltip = createMockTooltip();
    await act(async () => {
      await i18n.changeLanguage('zh');
      root.render(<RankingClientBadges clients={['keeper']} tooltip={zhTooltip} scopeKey="row:42" />);
    });
    expect(host.querySelector('[data-ranking-clients]')?.getAttribute('aria-label')).toBe('上报客户端');
    const zhMark = host.querySelector<HTMLElement>('[data-ranking-client="keeper"]')!;
    expect(zhMark.getAttribute('aria-label')).toBe('Keeper');
    await act(async () => zhMark.focus());
    expect(zhTooltip.showOnFocus).toHaveBeenCalledWith('row:42:keeper', ['通过 Keeper 上报'], zhMark);
    await act(async () => {
      zhMark.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(zhTooltip.showOnMouseEnter).toHaveBeenCalledWith('row:42:keeper', ['通过 Keeper 上报'], zhMark);

    const twTooltip = createMockTooltip();
    await act(async () => {
      await i18n.changeLanguage('zh-TW');
      root.render(
        <RankingClientBadges
          resolvedClients={[{ id: 'oh-my-cpa', name: 'Oh-My-CPA' }]}
          tooltip={twTooltip}
          scopeKey="podium:43"
        />,
      );
    });
    expect(host.querySelector('[data-ranking-clients]')?.getAttribute('aria-label')).toBe('上報用戶端');
    const twMark = host.querySelector<HTMLElement>('[data-ranking-client="oh-my-cpa"]')!;
    expect(twMark.getAttribute('aria-label')).toBe('Oh-My-CPA');
    await act(async () => twMark.focus());
    expect(twTooltip.showOnFocus).toHaveBeenCalledWith('podium:43:oh-my-cpa', ['透過 Oh-My-CPA 上報'], twMark);
    await act(async () => {
      twMark.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(twTooltip.showOnMouseEnter).toHaveBeenCalledWith('podium:43:oh-my-cpa', ['透過 Oh-My-CPA 上報'], twMark);
  });
});
