// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { resolve } from 'node:path';
import { compile } from 'sass';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Modal } from '../Modal';
import { Select } from '../Select';
import styles from '../Select.module.scss';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
const selectCSS = compile(resolve(process.cwd(), 'src/components/ui/Select.module.scss')).css;

describe('scoped candidate selection', () => {
  let container: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  beforeEach(() => {
    container = document.createElement('div');
    document.body.append(container);
    root = createRoot(container);
  });
  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('calls onOpen once per opening, not when callbacks or options change', async () => {
    const first = vi.fn();
    const next = vi.fn();
    const onChange = vi.fn();
    const render = async (onOpen: () => void, label: string) => {
      await act(async () => root.render(<StrictMode><Select value="a" options={[{ value: 'a', label }]} onChange={onChange} onOpen={onOpen} /></StrictMode>));
    };
    await render(first, 'Alpha');
    expect(first).not.toHaveBeenCalled();
    const trigger = container.querySelector<HTMLButtonElement>('button')!;
    await act(async () => trigger.click());
    expect(first).toHaveBeenCalledTimes(1);
    await render(next, 'Updated Alpha');
    expect(next).not.toHaveBeenCalled();
    expect(document.querySelector('[role="option"]')?.textContent).toBe('Updated Alpha');
    await act(async () => trigger.click());
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(next).toHaveBeenCalledTimes(1);
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith('a');
    await act(async () => trigger.click());
    expect(next).toHaveBeenCalledTimes(2);
  });

  it('displays a matching fallback selection without adding it to the candidates', async () => {
    const onChange = vi.fn();
    await act(async () => root.render(<Select value="saved" options={[{ value: '', label: 'All' }]} selectedOption={{ value: 'saved', label: 'Saved key' }} onChange={onChange} />));
    const trigger = container.querySelector<HTMLButtonElement>('button')!;
    expect(trigger.textContent).toContain('Saved key');
    await act(async () => trigger.click());
    expect(Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)).toEqual(['All']);
    await act(async () => trigger.click());
    await act(async () => root.render(<Select value="saved" options={[{ value: 'saved', label: 'Fresh label' }]} selectedOption={{ value: 'saved', label: 'Saved key' }} onChange={onChange} />));
    expect(trigger.textContent).toContain('Fresh label');
    await act(async () => root.render(<Select value="saved" options={[]} selectedOption={{ value: 'other', label: 'Wrong key' }} placeholder="Choose" onChange={onChange} />));
    expect(trigger.textContent).toContain('Choose');
    expect(trigger.textContent).not.toContain('Wrong key');
    await act(async () => root.render(<Select value="saved" options={[]} placeholder="Choose" onChange={onChange} />));
    expect(trigger.textContent).toContain('Choose');
    expect(onChange).not.toHaveBeenCalled();
  });
});

it('renders disabled selects with the shared inert control state', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const stylesheet = document.createElement('style');
  stylesheet.textContent = selectCSS.replace(/\.trigger(?=[:\s[])/g, `.${styles.trigger}`);
  document.head.appendChild(stylesheet);
  try {
    await act(async () => root.render(
      <Select value="a" options={[{ value: 'a', label: 'Alpha' }]} onChange={vi.fn()} disabled />
    ));
    const trigger = container.querySelector<HTMLButtonElement>('button')!;
    expect(trigger.disabled).toBe(true);
    expect(getComputedStyle(trigger).cursor).toBe('not-allowed');
    expect(getComputedStyle(trigger).opacity).toBe('0.6');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    stylesheet.remove();
  }
});

it.each([false, true])('does not interrupt pointer scrolling with automatic option alignment (searchable: %s)', async (searchable) => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Select
      value="0" options={Array.from({ length: 12 }, (_, index) => ({ value: String(index), label: `Model ${index}` }))}
      onChange={vi.fn()} search={searchable ? { placeholder: 'Model', noResultsText: 'No models' } : undefined}
    />));
    const trigger = container.querySelector<HTMLButtonElement>('button')!;
    await act(async () => trigger.click());
    const options = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
    const viewport = document.querySelector<HTMLElement>('[data-menu-scroll-viewport]')!;
    vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 200, 100));
    vi.spyOn(options[1], 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 250, 200, 36));
    vi.spyOn(options[2], 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 300, 200, 36));
    const pageScroll = vi.spyOn(options[2], 'scrollIntoView');
    await act(async () => options[1].dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(viewport.scrollTop).toBe(0);
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
    expect(viewport.scrollTop).toBe(136);
    expect(pageScroll).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

it('opens touch search as a choice list and only focuses text input when requested', async () => {
  vi.stubGlobal('innerHeight', 640);
  const matchMedia = window.matchMedia.bind(window);
  vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
    const media = matchMedia(query);
    Object.defineProperty(media, 'matches', { value: query === '(pointer: coarse)' });
    return media;
  });
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  try {
    await act(async () => root.render(<Select value="a" ariaLabel="Model"
      options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]}
      search={{ placeholder: 'Search models', noResultsText: 'No models' }} onChange={onChange} />));
    const trigger = container.querySelector<HTMLButtonElement>('button[aria-label="Model: Alpha"]')!;
    expect(trigger).not.toBeNull();
    vi.spyOn(trigger.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(20, 400, 170, 40));
    await act(async () => trigger.click());
    const input = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(input).not.toBeNull();
    expect(document.activeElement).not.toBe(input);
    expect(input.closest<HTMLElement>('[style]')!.style.top).toBe('448px');
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
    await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1].click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith('b');
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);

    await act(async () => trigger.click());
    const searchInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await act(async () => {
      searchInput.focus();
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(searchInput, 'bet');
      searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(document.activeElement).toBe(searchInput);
    expect(Array.from(document.querySelectorAll('[role="option"]'), (option) => option.textContent)).toEqual(['Beta']);
    expect(onChange).toHaveBeenCalledTimes(1);
    await act(async () => searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger.click());
    expect(document.querySelectorAll('[role="option"]')).toHaveLength(2);
    await act(async () => document.body.dispatchEvent(new PointerEvent('pointerdown', { pointerType: 'touch', bubbles: true })));
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    await act(async () => trigger.click());
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })));
    const keyboardInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    expect(document.activeElement).toBe(keyboardInput);
    await act(async () => keyboardInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true })));
    expect(document.activeElement).toBe(trigger);
    expect(document.querySelector('[role="listbox"]')).toBeNull();

    await act(async () => trigger.click());
    const dismissInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
    await act(async () => dismissInput.focus());
    await act(async () => dismissInput.blur());
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => trigger.click());
    expect(document.querySelector('[role="listbox"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it('tracks the visible viewport after keyboard resize and pan without moving over the trigger', async () => {
  const viewport = Object.assign(new EventTarget(), { width: 390, height: 700, offsetLeft: 0, offsetTop: 0 });
  vi.stubGlobal('visualViewport', viewport);
  vi.stubGlobal('innerWidth', 390);
  vi.stubGlobal('innerHeight', 700);
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Select value="a" options={[{ value: 'a', label: 'Alpha' }]} onChange={vi.fn()} />));
    const trigger = container.querySelector('button')!;
    vi.spyOn(trigger.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(220, 200, 160, 40));
    await act(async () => trigger.click());
    const menu = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(menu.style.top).toBe('248px');
    viewport.height = 280;
    await act(async () => viewport.dispatchEvent(new Event('resize')));
    expect(menu.style.top).toBe('192px');
    expect(menu.style.transform).toBe('translateY(-100%)');
    expect(menu.style.maxHeight).toBe('184px');

    viewport.width = 300;
    viewport.height = 500;
    viewport.offsetTop = 100;
    viewport.offsetLeft = 20;
    await act(async () => viewport.dispatchEvent(new Event('scroll')));
    expect(menu.style.top).toBe('248px');
    expect(menu.style.transform).toBe('');
    expect(menu.style.left).toBe('152px');

    // 固定工具条中的锚点不动时，文档滚动也应更新菜单的文档坐标。
    vi.stubGlobal('scrollY', 300);
    vi.stubGlobal('scrollX', 30);
    await act(async () => window.dispatchEvent(new Event('scroll')));
    expect(menu.style.position).toBe('absolute');
    expect(menu.style.top).toBe('548px');
    expect(menu.style.left).toBe('182px');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  }
});

it('closes the nested list before the settings dialog on Escape', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  const close = vi.fn();
  try {
    await act(async () => root.render(
      <Modal open title="Schedule" onClose={close}>
        <Select value="mon" options={[{ value: 'mon', label: 'Monday' }]} onChange={vi.fn()} ariaLabel="Weekday" />
      </Modal>
    ));
    const trigger = document.querySelector<HTMLButtonElement>('[aria-label="Weekday: Monday"]')!;
    await act(async () => trigger.click());
    expect(document.querySelector('[role="listbox"]')).not.toBeNull();
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(document.querySelector('[role="listbox"]')).toBeNull();
    expect(close).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(trigger);
    await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(close).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});

it.each([{ x: 120, expected: 120 }, { x: 980, expected: 836 }])(
  'aligns a wider menu with its trigger and keeps it inside the viewport at $x',
  async ({ x, expected }) => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    vi.stubGlobal('innerWidth', 1024);
    try {
      await act(async () => root.render(<Select value="a" options={[{ value: 'a', label: 'API Key' }]} onChange={vi.fn()} dropdownMinWidth={180} />));
      const trigger = container.querySelector('button')!;
      vi.spyOn(trigger.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(x, 50, 44, 36));
      await act(async () => trigger.click());
      const menu = document.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(menu.style.width).toBe('180px');
      expect(menu.style.left).toBe(`${expected}px`);
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    }
  }
);

it('follows its anchor when layout moves it without resizing the trigger or viewport', async () => {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  try {
    await act(async () => root.render(<Select value="a" options={[{ value: 'a', label: 'API Key' }]} onChange={vi.fn()} />));
    const trigger = container.querySelector('button')!;
    const bounds = vi.spyOn(trigger.parentElement!, 'getBoundingClientRect').mockReturnValue(new DOMRect(600, 80, 180, 44));
    await act(async () => trigger.click());
    const menu = document.querySelector<HTMLElement>('[role="listbox"]')!;
    expect(menu.style.left).toBe('600px');
    bounds.mockReturnValue(new DOMRect(38, 140, 180, 44));
    await act(async () => { await new Promise(requestAnimationFrame); });
    expect(menu.style.left).toBe('38px');
    expect(menu.style.top).toBe('192px');
  } finally {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
  }
});

describe('Select pill geometry, sizes, and variants', () => {
  it('uses pill radius, focus-visible ring, invalid ring, subtle/ghost variants, and modal-popover z-index in styles', () => {
    expect(selectCSS).toMatch(/\.trigger\s*\{[^}]*border-radius:\s*var\(--keeper-radius-pill\);/);
    expect(selectCSS).toMatch(/\.trigger\s*\{[^}]*box-shadow:\s*none;/);
    expect(selectCSS).toMatch(/\.trigger:focus-visible\s*\{[^}]*box-shadow:\s*var\(--keeper-focus-ring\);/);
    expect(selectCSS).toMatch(/\.trigger\[aria-invalid=true\]\s*\{[^}]*border-color:\s*var\(--danger-color\);/);
    expect(selectCSS).toMatch(/\.trigger\[aria-invalid=true\]:focus-visible[\s\S]*?box-shadow:\s*var\(--keeper-error-ring\);/);
    expect(selectCSS).toMatch(/\.sizeSm\s*\{[^}]*height:\s*var\(--keeper-control-height-sm\);/);
    expect(selectCSS).toMatch(/\.sizeMd\s*\{[^}]*height:\s*var\(--keeper-control-height-md\);/);
    expect(selectCSS).toMatch(/\.sizeLg\s*\{[^}]*height:\s*var\(--keeper-control-height-lg\);/);
    expect(selectCSS).toMatch(/\.variantSubtle\s*\{[^}]*background-color:\s*var\(--keeper-surface-subtle\);/);
    expect(selectCSS).toMatch(/\.variantGhost\s*\{[^}]*border-color:\s*transparent;[^}]*background-color:\s*transparent;/);
    expect(selectCSS).toMatch(/\.dropdown\s*\{[^}]*z-index:\s*var\(--keeper-z-modal-popover\);/);
    expect(selectCSS).toMatch(/\.touchSearchInput\s*\{[^}]*height:\s*calc\(44px\s*\/\s*var\(--search-scale\)\);[^}]*font-size:\s*16px;/);
  });

  it('applies size tiers, variants, aria-invalid, and triggerClassName cleanly across button and searchable modes', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <Select
          value="a"
          options={[{ value: 'a', label: 'Alpha' }]}
          onChange={vi.fn()}
          size="sm"
          variant="subtle"
          triggerClassName="custom-trigger"
          ariaInvalid
        />,
      ));
      const button = container.querySelector<HTMLButtonElement>('button')!;
      expect(button.className).toContain(styles.sizeSm);
      expect(button.className).toContain(styles.variantSubtle);
      expect(button.className).toContain('custom-trigger');
      expect(button.getAttribute('aria-invalid')).toBe('true');

      await act(async () => root.render(
        <Select
          value="a"
          options={[{ value: 'a', label: 'Alpha' }]}
          onChange={vi.fn()}
          size="lg"
          variant="ghost"
          triggerClassName="nav-trigger"
          search={{ placeholder: 'Find', noResultsText: 'None' }}
        />,
      ));
      const searchTrigger = container.querySelector<HTMLButtonElement>('button')!;
      const closedClassName = searchTrigger.className;
      expect(closedClassName).toContain(styles.sizeLg);
      expect(closedClassName).toContain(styles.variantGhost);
      expect(closedClassName).toContain('nav-trigger');
      await act(async () => searchTrigger.click());
      expect(searchTrigger.getAttribute('aria-expanded')).toBe('true');
      expect(searchTrigger.className).toBe(closedClassName);
      expect(searchTrigger.textContent).toContain('Alpha');
      const popoverSearch = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      expect(popoverSearch.className).toContain(styles.popoverSearchInput);
      expect(popoverSearch.className).not.toContain(styles.sizeLg);
      expect(popoverSearch.className).not.toContain(styles.variantGhost);
      expect(popoverSearch.className).not.toContain('nav-trigger');
      expect(document.activeElement).toBe(popoverSearch);
      await act(async () => searchTrigger.click());
      expect(searchTrigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('keeps touchSearchInput isolated from outer size and variant overrides', async () => {
    const matchMedia = window.matchMedia.bind(window);
    vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const media = matchMedia(query);
      Object.defineProperty(media, 'matches', { value: query === '(pointer: coarse)' });
      return media;
    });
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <Select
          value="a"
          options={[{ value: 'a', label: 'Alpha' }]}
          onChange={vi.fn()}
          size="lg"
          variant="subtle"
          triggerClassName="outer-trigger"
          search={{ placeholder: 'Find', noResultsText: 'None' }}
        />,
      ));
      const trigger = container.querySelector<HTMLButtonElement>('button')!;
      expect(trigger.className).toContain(styles.sizeLg);
      expect(trigger.className).toContain(styles.variantSubtle);
      expect(trigger.className).toContain('outer-trigger');

      await act(async () => trigger.click());
      const touchInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      expect(touchInput.className).toContain(styles.touchSearchInput);
      expect(touchInput.className).not.toContain(styles.sizeLg);
      expect(touchInput.className).not.toContain(styles.variantSubtle);
      expect(touchInput.className).not.toContain('outer-trigger');
    } finally {
      await act(async () => root.unmount());
      container.remove();
      vi.restoreAllMocks();
    }
  });

  it('forwards ariaLabelledBy to the popup listbox while preserving explicit ariaLabel precedence', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <div>
          <span id="field-heading">Pricing source</span>
          <Select
            value="a"
            options={[{ value: 'a', label: 'Models.dev' }]}
            onChange={vi.fn()}
            ariaLabelledBy="field-heading"
          />
        </div>,
      ));
      await act(async () => container.querySelector('button')!.click());
      const standardListbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(standardListbox.getAttribute('aria-labelledby')).toBe('field-heading');
      expect(standardListbox.getAttribute('aria-label')).toBeNull();
      await act(async () => container.querySelector('button')!.click());

      await act(async () => root.render(
        <div>
          <span id="search-heading">Model</span>
          <Select
            value="a"
            options={[{ value: 'a', label: 'Alpha' }]}
            onChange={vi.fn()}
            ariaLabelledBy="search-heading"
            search={{ placeholder: 'Find', noResultsText: 'None' }}
          />
        </div>,
      ));
      await act(async () => container.querySelector<HTMLButtonElement>('button')!.click());
      const searchListbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(searchListbox.getAttribute('aria-labelledby')).toBe('search-heading');

      await act(async () => root.render(
        <Select
          value="10"
          options={[{ value: '10', label: '10' }]}
          onChange={vi.fn()}
          ariaLabel="Rows per page: 10"
          ariaLabelledBy="ignored-heading"
        />,
      ));
      await act(async () => container.querySelector('button')!.click());
      const explicitListbox = document.querySelector<HTMLElement>('[role="listbox"]')!;
      expect(explicitListbox.getAttribute('aria-label')).toBe('Rows per page: 10');
      expect(explicitListbox.getAttribute('aria-labelledby')).toBeNull();
      // 已包含当前值的显式 ariaLabel 不应重复拼接。
      expect(container.querySelector('button')?.getAttribute('aria-label')).toBe('Rows per page: 10');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('does not falsely highlight the first unselected option on pointer open and shows a checkmark on the active option', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    try {
      await act(async () => root.render(
        <Select
          value=""
          placeholder="Choose one"
          emptyText="Nothing here"
          options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]}
          onChange={vi.fn()}
        />,
      ));
      const trigger = container.querySelector<HTMLButtonElement>('button')!;
      await act(async () => trigger.click());
      const options = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
      expect(options[0].className).not.toContain(styles.optionHighlighted);
      expect(trigger.getAttribute('aria-activedescendant')).toBeNull();
      expect(document.querySelector(`.${styles.optionCheck}`)).toBeNull();

      // 键盘打开时应立即高亮首项。
      await act(async () => trigger.click());
      await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })));
      expect(document.querySelectorAll<HTMLButtonElement>('[role="option"]')[0].className).toContain(styles.optionHighlighted);

      // 选中项展示对勾图标，空选项列表展示 emptyText。
      await act(async () => root.render(
        <Select
          value="b"
          placeholder="Choose one"
          emptyText="Nothing here"
          options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]}
          onChange={vi.fn()}
        />,
      ));
      const updatedOptions = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
      expect(updatedOptions[0].querySelector(`.${styles.optionCheck}`)).toBeNull();
      expect(updatedOptions[1].querySelector(`.${styles.optionCheck} svg`)).not.toBeNull();

      await act(async () => root.render(
        <Select value="" placeholder="Choose one" emptyText="Nothing here" options={[]} onChange={vi.fn()} />,
      ));
      expect(document.querySelector('[role="status"]')?.textContent).toBe('Nothing here');
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('highlights the current value on pointer open so Enter confirms it', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const onChange = vi.fn();
    try {
      await act(async () => root.render(
        <Select
          value="b"
          options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }, { value: 'c', label: 'Gamma' }]}
          onChange={onChange}
        />,
      ));
      const trigger = container.querySelector<HTMLButtonElement>('button')!;
      await act(async () => trigger.click());
      const options = document.querySelectorAll<HTMLButtonElement>('[role="option"]');
      expect(trigger.getAttribute('aria-activedescendant')).toBe(options[1].id);

      await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      expect(onChange).toHaveBeenCalledWith('b');
      expect(trigger.getAttribute('aria-expanded')).toBe('false');
      expect(document.querySelector('[role="listbox"]')).toBeNull();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });

  it('closes only the dropdown on modal overlay click or Escape from popover search before closing the parent Modal', async () => {
    const container = document.createElement('div');
    document.body.append(container);
    const root = createRoot(container);
    const close = vi.fn();
    try {
      await act(async () => root.render(
        <Modal open title="Import" onClose={close}>
          <Select
            value="a"
            ariaLabel="Credential"
            options={[{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]}
            search={{ placeholder: 'Search credentials', noResultsText: 'None' }}
            onChange={vi.fn()}
          />
        </Modal>,
      ));
      const trigger = document.querySelector<HTMLButtonElement>('button[aria-label="Credential: Alpha"]')!;
      const overlay = document.querySelector<HTMLElement>('.modal-overlay')!;

      // 第一次点遮罩（pointerdown + mousedown）只收起下拉菜单、不关闭弹窗，且把焦点归还触发按钮；
      // 同时验证 Modal 初始聚焦定时器不会抢走弹层搜索框焦点。
      await act(async () => {
        trigger.click();
        await new Promise((resolve) => window.setTimeout(resolve, 0));
      });
      expect(document.querySelector('[role="listbox"]')).not.toBeNull();
      expect(document.activeElement).toBe(document.querySelector('input[role="combobox"]'));
      await act(async () => {
        overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
        overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      });
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(close).not.toHaveBeenCalled();

      // 搜索框聚焦时按 Esc 只收起下拉并把焦点归还给触发按钮。
      await act(async () => trigger.click());
      const searchInput = document.querySelector<HTMLInputElement>('input[role="combobox"]')!;
      expect(document.activeElement).toBe(searchInput);
      await act(async () => searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })));
      expect(document.querySelector('[role="listbox"]')).toBeNull();
      expect(document.activeElement).toBe(trigger);
      expect(close).not.toHaveBeenCalled();

      // 下拉已关闭后，再次点遮罩正常关闭父弹窗。
      await act(async () => {
        overlay.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, cancelable: true }));
        overlay.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }));
      });
      expect(close).toHaveBeenCalledOnce();
    } finally {
      await act(async () => root.unmount());
      container.remove();
    }
  });
});
