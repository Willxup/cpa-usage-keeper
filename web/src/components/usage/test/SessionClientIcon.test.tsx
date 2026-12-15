import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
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

  it.each([null, { id: 'zed', name: 'Zed' }, { id: 'continue', name: 'Continue' }, { id: 't3-code', name: 'T3 Code' }, { id: 'constructor', name: 'Custom' }])('keeps accessible identity on generic fallback %s', (client) => {
    const html = renderToStaticMarkup(<ClientIcon client={client} />);
    expect(html).toContain(`aria-label="${client?.name || 'Unknown client'}"`);
    expect(html).not.toContain('data-provider-brand-icon=');
    expect(html).toContain('<svg');
  });
});
