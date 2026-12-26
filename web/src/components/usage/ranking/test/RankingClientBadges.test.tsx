// @vitest-environment happy-dom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import easyCliProxyApiIcon from '@/assets/icons/easy-cliproxyapi.webp';
import keeperIcon from '@/assets/icons/keeper.svg';
import ohMyCpaDarkIcon from '@/assets/icons/oh-my-cpa-dark.svg';
import ohMyCpaIcon from '@/assets/icons/oh-my-cpa.svg';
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
      ]).map(({ id, name }) => ({ id, name })),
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

    // 标记走统一的品牌图标：12px 小方标、装饰性图片，无障碍名称只在外层锚点上。
    const icons = marks.map((mark) => mark.querySelector<HTMLElement>('[data-provider-brand-icon]')!);
    expect(icons.map((icon) => icon.getAttribute('data-provider-brand-icon'))).toEqual(['keeper', 'easy-cliproxyapi', 'oh-my-cpa']);
    expect(icons.map((icon) => icon.getAttribute('data-provider-brand-icon-tone'))).toEqual(['mark', 'mark', 'mark']);
    expect(icons.map((icon) => icon.getAttribute('aria-hidden'))).toEqual(['true', 'true', 'true']);
    expect(icons.map((icon) => [icon.style.width, icon.style.height])).toEqual([['12px', '12px'], ['12px', '12px'], ['12px', '12px']]);
    expect(icons.map((icon) => icon.querySelectorAll('img[alt=""]').length)).toEqual([1, 1, 2]);
    expect(icons[0].querySelector('img')?.getAttribute('src')).toBe(keeperIcon);

    // EasyCLIProxyAPI 的栅格图标缩到 11px 并保留 2.5px 圆角。
    expect(icons[1].style.getPropertyValue('--provider-brand-icon-scale')).toBe(String(11 / 12));
    expect(icons[1].querySelector('img')?.getAttribute('src')).toBe(easyCliProxyApiIcon);
    expect(icons[1].querySelector('img')?.style.borderRadius).toBe('2.5px');

    // Oh-My-CPA 按主题切换浅色与深色两套配色。
    expect([...icons[2].querySelectorAll('img')].map((img) => img.getAttribute('src'))).toEqual([ohMyCpaIcon, ohMyCpaDarkIcon]);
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
          resolvedClients={resolveRankingClients(['oh-my-cpa'])}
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
