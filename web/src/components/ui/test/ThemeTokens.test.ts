import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compile } from 'sass';
import { describe, expect, it } from 'vitest';

const themesCSS = compile(resolve(process.cwd(), 'src/styles/themes.scss')).css;
const usagePageStyles = readFileSync(resolve(process.cwd(), 'src/pages/UsagePage.module.scss'), 'utf8');
const mainEntrySource = readFileSync(resolve(process.cwd(), 'src/main.tsx'), 'utf8');

const themeBlock = (theme?: 'white' | 'dark'): string => {
  const selectorPattern = theme
    ? `\\[data-theme=(?:['"])?${theme}(?:['"])?\\]`
    : ':root';
  const match = themesCSS.match(new RegExp(`(?:^|\\n)${selectorPattern}\\s*\\{([^}]*)\\}`));
  return match?.[1] ?? '';
};

describe('theme design tokens', () => {
  const root = themeBlock();
  const white = themeBlock('white');
  const dark = themeBlock('dark');

  it('defines control heights, touch target, radius scale, and shared scroll height on :root', () => {
    expect(root).toContain('--keeper-control-height-xs: 28px;');
    expect(root).toContain('--keeper-control-height-sm: 32px;');
    expect(root).toContain('--keeper-control-height-md: 36px;');
    expect(root).toContain('--keeper-control-height-lg: 40px;');
    expect(root).toContain('--keeper-toolbar-control-height: 42px;');
    expect(root).toContain('--keeper-touch-target-min: 44px;');

    expect(root).toContain('--keeper-radius-pill: 999px;');
    expect(root).toContain('--keeper-card-radius: 24px;');
    expect(root).toContain('--keeper-subcard-radius: 16px;');
    expect(root).toContain('--keeper-radius-sm: 8px;');

    expect(root).toContain('--settings-list-scroll-height: 480px;');
    expect(usagePageStyles).not.toContain('--settings-list-scroll-height: 480px;');
  });

  it('defines subtle control surface and distinct focus/error rings across light, white, and dark themes', () => {
    expect(root).toContain('color-scheme: light;');
    expect(white).toContain('color-scheme: light;');
    expect(dark).toContain('color-scheme: dark;');

    expect(root).toContain('--keeper-surface-subtle: var(--bg-secondary);');
    expect(white).toContain('--keeper-surface-subtle: var(--bg-tertiary);');
    expect(dark).toContain('--keeper-surface-subtle: var(--bg-tertiary);');

    expect(root).toMatch(/--keeper-focus-ring:\s*0 0 0 3px /);
    expect(root).toMatch(/--keeper-error-ring:\s*0 0 0 3px /);
    expect(dark).toMatch(/--keeper-focus-ring:\s*0 0 0 3px /);
    expect(dark).toMatch(/--keeper-error-ring:\s*0 0 0 3px /);
  });

  it('separates warm amber notice warning tokens from legacy red error tokens in every theme', () => {
    for (const block of [root, white, dark]) {
      expect(block).toContain('--keeper-notice-warning-bg:');
      expect(block).toContain('--keeper-notice-warning-border:');
      expect(block).toContain('--keeper-notice-warning-text:');
      expect(block).not.toMatch(/--keeper-notice-warning-text:\s*var\(--(?:warning|error|danger)-color\)/);
      expect(block).toContain('--warning-bg:');
      expect(block).toContain('--warning-border:');
      expect(block).toContain('--warning-text:');
    }
  });

  it('defines the monotonic z-index layer scale', () => {
    const layers = [
      ['--keeper-z-overlay', '5'],
      ['--keeper-z-sticky', '10'],
      ['--keeper-z-toolbar', '30'],
      ['--keeper-z-header', '100'],
      ['--keeper-z-dropdown', '1000'],
      ['--keeper-z-modal', '2000'],
      ['--keeper-z-modal-popover', '2010'],
      ['--keeper-z-tooltip', '2100'],
      ['--keeper-z-toast', '3000'],
    ] as const;

    for (const [token, value] of layers) {
      expect(root).toContain(`${token}: ${value};`);
    }
  });

  it('loads global base styles and shared UI primitives before application routes in main.tsx', () => {
    const globalIdx = mainEntrySource.indexOf("import './styles/global.scss'");
    const uiIdx = mainEntrySource.indexOf("import './components/ui'");
    const appIdx = mainEntrySource.indexOf("import { StartupGate } from './StartupGate'");
    expect(globalIdx).toBeGreaterThanOrEqual(0);
    expect(uiIdx).toBeGreaterThan(globalIdx);
    expect(appIdx).toBeGreaterThan(uiIdx);
  });
});
