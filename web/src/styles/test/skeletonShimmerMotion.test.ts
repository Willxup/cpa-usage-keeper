import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { compile, compileString, type Importer } from 'sass';
import { describe, expect, it } from 'vitest';

const stylesDir = resolve(process.cwd(), 'src/styles');
const DEFAULT_SHIMMER_BASE = 'color-mix(in srgb, light-dark(var(--bg-tertiary), var(--bg-secondary)) 78%, var(--bg-primary))';
const DEFAULT_SHIMMER_HIGHLIGHT = 'var(--border-color)';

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
  expect(start, `missing @keyframes ${name}`).toBeGreaterThanOrEqual(0);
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

const extractRuleBlocks = (css: string, selector: string): string[] => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return Array.from(
    css.matchAll(new RegExp(`(?:^|\\n)\\s*${escaped}\\s*\\{([^}]*)\\}`, 'g')),
    (match) => match[1],
  );
};

const extractReducedMotionBlocks = (css: string): string => {
  const blocks: string[] = [];
  const marker = '@media (prefers-reduced-motion: reduce)';
  let searchFrom = 0;
  while (searchFrom < css.length) {
    const start = css.indexOf(marker, searchFrom);
    if (start === -1) break;
    const open = css.indexOf('{', start);
    let depth = 0;
    let end = open;
    for (let index = open; index < css.length; index += 1) {
      if (css[index] === '{') depth += 1;
      else if (css[index] === '}') {
        depth -= 1;
        if (depth === 0) {
          end = index;
          break;
        }
      }
    }
    blocks.push(css.slice(open + 1, end));
    searchFrom = end + 1;
  }
  return blocks.join('\n');
};

describe('shared skeleton-shimmer motion primitive and overview wiring', () => {
  it('defines keeper-skeleton-shimmer in components.scss for a seamless left-to-right sweep', () => {
    const componentsCss = compileScssFile('src/styles/components.scss');
    const keyframes = extractKeyframesBlock(componentsCss, 'keeper-skeleton-shimmer');

    expect(keyframes).toMatch(/from\s*\{\s*background-position:\s*0% 0;\s*\}/);
    expect(keyframes).toMatch(/to\s*\{\s*background-position:\s*-200% 0;\s*\}/);
  });

  it('compiles @mixin skeleton-shimmer with theme-aware defaults, custom overrides, and static reduced-motion fallback', () => {
    const css = compileString(
      `
        @use 'mixins' as *;
        .defaultSkeleton { @include skeleton-shimmer; }
        .customSkeleton { @include skeleton-shimmer(var(--custom-base), var(--custom-highlight), 2s); }
      `,
      { loadPaths: [stylesDir] },
    ).css;

    const defaultBlock = extractRuleBlocks(css, '.defaultSkeleton')[0];
    const customBlock = extractRuleBlocks(css, '.customSkeleton')[0];
    expect(defaultBlock).toBeDefined();
    expect(customBlock).toBeDefined();

    expect(defaultBlock).toContain(
      `background: linear-gradient(90deg, ${DEFAULT_SHIMMER_BASE}, ${DEFAULT_SHIMMER_HIGHLIGHT}, ${DEFAULT_SHIMMER_BASE});`,
    );
    expect(defaultBlock).toContain('background-size: 200% 100%;');
    expect(defaultBlock).toMatch(
      /animation:\s*(?:global\(keeper-skeleton-shimmer\)|keeper-skeleton-shimmer)\s+1\.4s\s+linear\s+infinite;/,
    );
    expect(defaultBlock).not.toContain('var(--well)');

    expect(customBlock).toContain(
      'background: linear-gradient(90deg, var(--custom-base), var(--custom-highlight), var(--custom-base));',
    );
    expect(customBlock).toContain('background-size: 200% 100%;');
    expect(customBlock).toMatch(
      /animation:\s*(?:global\(keeper-skeleton-shimmer\)|keeper-skeleton-shimmer)\s+2s\s+linear\s+infinite;/,
    );

    const reduced = extractReducedMotionBlocks(css);
    const defaultReduced = extractRuleBlocks(reduced, '.defaultSkeleton')[0];
    const customReduced = extractRuleBlocks(reduced, '.customSkeleton')[0];
    expect(defaultReduced).toContain('animation: none !important;');
    expect(defaultReduced).toContain(`background: ${DEFAULT_SHIMMER_BASE};`);
    expect(defaultReduced).not.toContain('linear-gradient(');

    expect(customReduced).toContain('animation: none !important;');
    expect(customReduced).toContain('background: var(--custom-base);');
    expect(customReduced).not.toContain('linear-gradient(');
  });

  it.each([
    'src/components/usage/StatCards.module.scss',
    'src/components/usage/OverviewActivity.module.scss',
    'src/components/usage/UsageComparisonCharts.module.scss',
  ])('compiles %s .skeleton with keeper-skeleton-shimmer and reduced-motion static fill', (stylesheet) => {
    const css = compileScssFile(stylesheet);
    const skeletonCss = extractRuleBlocks(css, '.skeleton').join('\n');

    expect(css).not.toContain('@keyframes shimmer');
    expect(skeletonCss).toContain(
      `background: linear-gradient(90deg, ${DEFAULT_SHIMMER_BASE}, ${DEFAULT_SHIMMER_HIGHLIGHT}, ${DEFAULT_SHIMMER_BASE});`,
    );
    expect(skeletonCss).toContain('background-size: 200% 100%;');
    expect(skeletonCss).toMatch(
      /animation:\s*(?:global\(keeper-skeleton-shimmer\)|keeper-skeleton-shimmer)\s+1\.4s\s+linear\s+infinite;/,
    );

    const reduced = extractReducedMotionBlocks(css);
    const reducedSkeleton = extractRuleBlocks(reduced, '.skeleton').join('\n');
    expect(reducedSkeleton).toContain('animation: none !important;');
    expect(reducedSkeleton).toContain(`background: ${DEFAULT_SHIMMER_BASE};`);
  });

  it('preserves StatCards trace reveal animation and its reduced-motion disablement', () => {
    const css = compileScssFile('src/components/usage/StatCards.module.scss');
    const traceBlock = extractRuleBlocks(css, '.trace')[0];
    const revealKeyframes = extractKeyframesBlock(css, 'reveal');
    const reduced = extractReducedMotionBlocks(css);
    const reducedTrace = extractRuleBlocks(reduced, '.trace')[0];

    expect(traceBlock).toContain('animation: reveal 0.5s ease-out;');
    expect(revealKeyframes).toContain('clip-path:');
    expect(reducedTrace).toContain('animation: none;');
  });
});
