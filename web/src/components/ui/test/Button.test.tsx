import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { renderToStaticMarkup } from 'react-dom/server';
import { compile } from 'sass';
import { describe, expect, it } from 'vitest';
import { Button } from '../Button';
import buttonStyles from '../Button.module.scss';
import { MainActionButton } from '../MainActionButton';

const buttonCSS = compile(resolve(process.cwd(), 'src/components/ui/Button.module.scss')).css;
const componentsStyles = readFileSync(resolve(process.cwd(), 'src/styles/components.scss'), 'utf8');

describe('Button', () => {
  it('defaults to pill geometry and compact sm (32px) sizing while preserving semantic hooks', () => {
    const defaultBtn = renderToStaticMarkup(<Button>Save</Button>);
    const primaryAction = renderToStaticMarkup(<Button appearance="action">Save</Button>);
    const dangerAction = renderToStaticMarkup(
      <Button appearance="action" variant="danger">Delete</Button>,
    );
    const mediumBtn = renderToStaticMarkup(<Button size="md" elevation="raised">Sign in</Button>);

    expect(defaultBtn).toContain('btn btn-primary btn-sm');
    expect(defaultBtn).toContain(buttonStyles.button);
    expect(defaultBtn).toContain(buttonStyles.sizeSm);
    expect(defaultBtn).toContain(buttonStyles.flat);

    expect(primaryAction).toContain('btn btn-primary btn-action btn-sm');
    expect(primaryAction).toContain(buttonStyles.raised);

    expect(dangerAction).toContain('btn btn-danger btn-action btn-sm');
    expect(dangerAction).toContain(buttonStyles.flat);

    expect(mediumBtn).toContain(buttonStyles.sizeMd);
    expect(mediumBtn).toContain(buttonStyles.raised);

    expect(buttonCSS).toMatch(/\.button\s*\{[^}]*border-radius:\s*var\(--keeper-radius-pill\);/);
    expect(buttonCSS).toMatch(/\.sizeXs\s*\{[^}]*min-height:\s*var\(--keeper-control-height-xs\);/);
    expect(buttonCSS).toMatch(/\.sizeSm\s*\{[^}]*min-height:\s*var\(--keeper-control-height-sm\);/);
    expect(buttonCSS).toMatch(/\.sizeMd\s*\{[^}]*min-height:\s*var\(--keeper-control-height-md\);/);
    expect(componentsStyles).not.toMatch(/(?:^|\n)\.btn\s*\{/);
  });

  it('preserves a visible keyboard focus indicator on both flat and raised variants', () => {
    expect(buttonCSS).toMatch(
      /\.button:focus-visible\s*\{[^}]*outline:\s*2px solid var\(--primary-color\);[^}]*box-shadow:\s*var\(--keeper-focus-ring\);/,
    );
    expect(buttonCSS).toMatch(
      /\.raised\.primary:focus-visible\s*\{[^}]*box-shadow:\s*var\(--keeper-focus-ring\),/,
    );
    expect(buttonCSS).toMatch(
      /\.raised\.secondary:focus-visible,[\s\S]*?\.raised\.ghost:focus-visible\s*\{[^}]*box-shadow:\s*var\(--keeper-focus-ring\),/,
    );
    expect(buttonCSS).toMatch(
      /\.raised\.danger:focus-visible\s*\{[^}]*box-shadow:\s*var\(--keeper-error-ring\);/,
    );
  });
});

describe('MainActionButton', () => {
  it('forwards button state and custom classes while keeping the 32px pill inside the 42px shell', () => {
    const html = renderToStaticMarkup(
      <MainActionButton
        shellClassName="page-action-shell"
        className="page-action-trigger"
        loading
        data-page-action="refresh"
      >
        Refresh
      </MainActionButton>,
    );

    expect(html).toContain(`main-action-button-shell ${buttonStyles.mainActionShell} page-action-shell`);
    expect(html).toContain('btn btn-primary btn-action btn-sm');
    expect(html).toContain(`main-action-button ${buttonStyles.mainAction} page-action-trigger`);
    expect(html).toContain('data-page-action="refresh"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('disabled=""');
    expect(html).toContain('class="loading-spinner"');

    expect(buttonCSS).toMatch(/\.mainActionShell\s*\{[^}]*min-height:\s*var\(--keeper-toolbar-control-height\);/);
    expect(buttonCSS).toMatch(/\.button\.mainAction\s*\{[^}]*min-height:\s*var\(--keeper-control-height-sm\);/);
    expect(buttonCSS).toMatch(
      /:global\(\[data-theme=(?:['"])?white(?:['"])?\]\)\s+\.mainActionShell\s*\{[^}]*background:\s*var\(--keeper-surface-subtle\);/,
    );
  });

  it('respects reduced motion for raised actions and main action buttons', () => {
    expect(buttonCSS).toMatch(
      /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\.button\.mainAction[\s\S]*?transition: none;[\s\S]*?transform: none;/,
    );
  });
});
