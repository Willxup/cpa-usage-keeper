import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile, compileString, type Importer } from 'sass';
import { describe, expect, it } from 'vitest';

const stylesDir = resolve(process.cwd(), 'src/styles');

const aliasImporter: Importer = {
  findFileUrl(url) {
    if (!url.startsWith('@/')) return null;
    return pathToFileURL(resolve(process.cwd(), 'src', url.slice(2)));
  },
};

const compileScssFile = (relativePath: string) =>
  compile(resolve(process.cwd(), relativePath), {
    loadPaths: [stylesDir],
    importers: [aliasImporter],
  }).css;

const extractKeyframesBlock = (css: string, name: string): string => {
  const marker = `@keyframes ${name}`;
  const start = css.indexOf(marker);
  expect(start).toBeGreaterThanOrEqual(0);
  const open = css.indexOf('{', start);
  let depth = 0;
  for (let index = open; index < css.length; index += 1) {
    if (css[index] === '{') depth += 1;
    else if (css[index] === '}') {
      depth -= 1;
      if (depth === 0) {
        return css.slice(open + 1, index);
      }
    }
  }
  throw new Error(`Unclosed @keyframes ${name}`);
};

const extractRuleBlock = (css: string, selector: string): string => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`));
  expect(match, `missing CSS rule for ${selector}`).not.toBeNull();
  return match![1];
};

describe('shared section-enter motion tokens and safety rules', () => {
  it('defines keeper-section-rise with pure opacity and translate3d without scale or blur', () => {
    const componentsCss = compileScssFile('src/styles/components.scss');
    const keyframes = extractKeyframesBlock(componentsCss, 'keeper-section-rise');

    expect(keyframes).toContain('opacity: 0;');
    expect(keyframes).toContain('transform: translate3d(0, var(--keeper-enter-y, 10px), 0);');
    expect(keyframes).toContain('opacity: 1;');
    expect(keyframes).toContain('transform: translate3d(0, 0, 0);');
    expect(keyframes).not.toContain('scale(');
    expect(keyframes).not.toContain('blur(');
  });

  it('enforces backwards fill-mode, caps stagger at step 3, and disables motion under prefers-reduced-motion', () => {
    const css = compileString(
      `
        @use 'mixins' as *;
        .step0 { @include section-enter; }
        .step1 { @include section-enter(1); }
        .step2 { @include section-enter(2); }
        .step3 { @include section-enter(3); }
        .step5 { @include section-enter(5); }
        .custom { @include section-enter(0, 6px, 240ms); }
      `,
      { loadPaths: [stylesDir] },
    ).css;

    const step0 = extractRuleBlock(css, '.step0');
    const step1 = extractRuleBlock(css, '.step1');
    const step2 = extractRuleBlock(css, '.step2');
    const step3 = extractRuleBlock(css, '.step3');
    const step5 = extractRuleBlock(css, '.step5');
    const custom = extractRuleBlock(css, '.custom');

    expect(step0).toContain('--keeper-enter-y: 10px;');
    expect(step0).toMatch(
      /animation:\s*(?:global\(keeper-section-rise\)|keeper-section-rise)\s+360ms\s+cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)\s+backwards;/,
    );
    expect(step0).not.toContain('animation-delay:');
    expect(step0).not.toContain('opacity: 0');
    expect(css).not.toMatch(/\b(?:forwards|both)\b/);
    expect(css).not.toContain('scale(');
    expect(css).not.toContain('blur(');

    expect(step1).toContain('animation-delay: 45ms;');
    expect(step2).toContain('animation-delay: 90ms;');
    expect(step3).toContain('animation-delay: 135ms;');
    expect(step5).toContain('animation-delay: 135ms;');

    expect(custom).toContain('--keeper-enter-y: 6px;');
    expect(custom).toMatch(
      /animation:\s*(?:global\(keeper-section-rise\)|keeper-section-rise)\s+240ms\s+cubic-bezier\(0\.22,\s*1,\s*0\.36,\s*1\)\s+backwards;/,
    );

    const reducedBlocks = Array.from(
      css.matchAll(/@media\s*\(prefers-reduced-motion:\s*reduce\)\s*\{([\s\S]*?)\n\}/g),
      (match) => match[1],
    ).join('\n');
    for (const selector of ['.step0', '.step1', '.step2', '.step3', '.step5', '.custom']) {
      expect(reducedBlocks).toContain(selector);
    }
    expect(reducedBlocks).toContain('animation: none !important;');
  });

  it('keeps shell containers free of transform while scoping login, startup, and overview pending rules safely', () => {
    const pageShellCss = compileScssFile('src/components/dashboard/PageShell.module.scss');
    for (const selector of ['.pageShell', '.contentColumn', '.container']) {
      const block = extractRuleBlock(pageShellCss, selector);
      expect(block).not.toContain('transform:');
      expect(block).not.toContain('keeper-section-rise');
      expect(block).not.toMatch(/overflow:\s*(?:hidden|clip)/);
    }

    const loginCss = compileScssFile('src/pages/LoginPage.module.scss');
    expect(extractRuleBlock(loginCss, '.loginCard')).toMatch(/keeper-section-rise.*backwards/);
    expect(extractRuleBlock(loginCss, '.brandBlock')).toContain('transform: translateY(-50px);');
    expect(extractRuleBlock(loginCss, '.brandBlock')).not.toContain('keeper-section-rise');
    expect(extractRuleBlock(loginCss, '.utilityDock')).toContain('transform: translateY(24px);');
    expect(extractRuleBlock(loginCss, '.utilityDock')).not.toContain('keeper-section-rise');

    const startupCss = compileScssFile('src/pages/StartupPage.module.scss');
    const startupHeader = extractRuleBlock(startupCss, '.header');
    const startupCard = extractRuleBlock(startupCss, '.card');
    expect(startupHeader).toContain('--keeper-enter-y: 8px;');
    expect(startupHeader).toMatch(/(?:global\(keeper-section-rise\)|keeper-section-rise)\s+240ms.*backwards/);
    expect(startupHeader).not.toContain('animation-delay:');
    expect(startupCard).toContain('--keeper-enter-y: 8px;');
    expect(startupCard).toMatch(/(?:global\(keeper-section-rise\)|keeper-section-rise)\s+240ms.*backwards/);
    expect(startupCard).toContain('animation-delay: 45ms;');

    const overviewCss = compileScssFile('src/components/usage/OverviewActivity.module.scss');
    expect(overviewCss).not.toContain('.overviewEnterPending');
    expect(extractRuleBlock(overviewCss, '.overviewEnterStep0')).toMatch(/keeper-section-rise.*backwards/);
    expect(extractRuleBlock(overviewCss, '.overviewEnterStep1')).toContain('animation-delay: 45ms;');
    expect(extractRuleBlock(overviewCss, '.overviewEnterStep2')).toContain('animation-delay: 90ms;');
  });
});
