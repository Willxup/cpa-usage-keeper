// @vitest-environment happy-dom

import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import cindyIcon from '@/assets/icons/cindy.svg';
import orcaIcon from '@/assets/icons/orca.svg';
import t3CodeIcon from '@/assets/icons/t3-code.svg';
import { usePortalTooltip } from '@/components/ui/PortalTooltip';
import type { UsageSession } from '@/lib/types';
import { SessionClientIcon } from '../SessionClientIcon';

function ClientIcon({ client }: { client: UsageSession['client'] }) {
  return <SessionClientIcon client={client} fallbackLabel="Unknown client" tooltipActions={usePortalTooltip()} />;
}

describe('SessionClientIcon', () => {
  it.each([
    ['antigravity', 'antigravity'], ['claude-code', 'claude'], ['codex', 'codex'], ['codex-cli', 'codex'],
    ['cdpa', 'cdpa'], ['codebuddy', 'codebuddy'], ['codegeex', 'zai'], ['gemini-cli', 'gemini'], ['grok-build', 'xai'],
    ['qwen-code', 'qwen'], ['opencode', 'opencode'], ['cline', 'cline'], ['roo-code', 'roocode'],
    ['kimi-cli', 'kimi'], ['pi', 'pi'], ['deepseek-harness', 'deepseek'],
    ['github-copilot-chat', 'githubcopilot'], ['workbuddy', 'workbuddy'], ['zcode', 'zai'],
  ])('maps %s to its explicit brand %s', (id, brand) => {
    const html = renderToStaticMarkup(<ClientIcon client={{ id, name: id }} />);
    expect(html).toContain(`data-provider-brand-icon="${brand}"`);
    expect(html).toContain(`aria-label="${id}"`);
    expect(html).toContain('data-provider-brand-icon-tone="avatar"');
  });

  it.each([
    ['t3-code', 'T3 Code', t3CodeIcon], ['orca', 'Orca', orcaIcon], ['cindy', 'Cindy', cindyIcon],
  ])('shows a dedicated avatar and a single accessible name for %s', (id, name, src) => {
    const html = renderToStaticMarkup(<ClientIcon client={{ id, name }} />);
    const doc = new DOMParser().parseFromString(html, 'text/html');
    expect(doc.querySelectorAll('[role="img"]')).toHaveLength(1);
    expect(doc.querySelector('[role="img"]')?.getAttribute('aria-label')).toBe(name);
    expect(doc.querySelector('img[alt=""]')?.getAttribute('src')).toBe(src);
    // 客户端头像自带底色：走统一组件，但不叠加背景、缩放或描边。
    const avatar = doc.querySelector<HTMLElement>(`[data-provider-brand-icon="${id}"]`)!;
    expect(avatar.getAttribute('data-provider-brand-icon-tone')).toBe('avatar');
    expect(avatar.getAttribute('style')).toBe('width:20px;height:20px');
    expect(avatar.hasAttribute('data-provider-brand-icon-outline')).toBe(false);
  });

  it.each([null, { id: 'zed', name: 'Zed' }, { id: 'continue', name: 'Continue' }, { id: 'constructor', name: 'Custom' }])('keeps accessible identity on generic fallback %s', (client) => {
    const html = renderToStaticMarkup(<ClientIcon client={client} />);
    expect(html).toContain(`aria-label="${client?.name || 'Unknown client'}"`);
    expect(html).not.toContain('data-provider-brand-icon=');
    expect(html).toContain('<svg');
  });
});
