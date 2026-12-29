import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const toolbarStyles = readFileSync(new URL('../../../components/dashboard/DashboardToolbar.module.scss', import.meta.url), 'utf8');

describe('KeyViewerShell toolbar layer', () => {
  it('keeps the viewer toolbar sticky above page content', () => {
    const toolbarBlock = toolbarStyles.match(/\.host\s*\{[\s\S]*?\n\}/)?.[0] ?? '';

    expect(toolbarBlock).toContain('position: sticky;');
    expect(toolbarBlock).toContain('z-index: 30;');
  });
});
