// @vitest-environment happy-dom

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PaginationBar } from '../PaginationBar';
import paginationStyles from '../PaginationBar.module.scss';

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

describe('PaginationBar', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
  });

  it('renders sort sizer, subtle sm selects without label wraps, and page navigation controls', async () => {
    const onPageChange = vi.fn();
    const onPageSizeChange = vi.fn();
    const onSortChange = vi.fn();

    await act(async () => {
      root.render(
        <PaginationBar
          page={2}
          total={45}
          totalPages={5}
          pageSize={10}
          pageSizeOptions={[10, 20, 50]}
          sortValue="priority"
          sortLabel="Order by"
          sortOptions={[
            { value: 'priority', label: 'Priority' },
            { value: 'total_requests', label: 'Total Requests' },
          ]}
          previousLabel="Previous"
          nextLabel="Next"
          rowsPerPageLabel="Rows per page"
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          onSortChange={onSortChange}
        />,
      );
    });

    expect(container.querySelector('label')).toBeNull();
    const sizer = container.querySelector<HTMLElement>('[data-pagination-sort-sizer="true"]')!;
    expect(sizer.getAttribute('aria-hidden')).toBe('true');
    expect(sizer.textContent).toContain('Priority');
    expect(sizer.textContent).toContain('Total Requests');

    const sortTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Order by: Priority"]')!;
    await act(async () => sortTrigger.click());
    const sortOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((option) => option.textContent === 'Total Requests')!;
    await act(async () => sortOption.click());
    expect(onSortChange).toHaveBeenCalledWith('total_requests');

    const pageSizeTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Rows per page: 10"]')!;
    await act(async () => pageSizeTrigger.click());
    const sizeOption = [...document.querySelectorAll<HTMLButtonElement>('[role="option"]')]
      .find((option) => option.textContent === '50')!;
    await act(async () => sizeOption.click());
    expect(onPageSizeChange).toHaveBeenCalledWith(50);

    const prev = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Previous')!;
    const next = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Next')!;
    expect(container.textContent).toContain('2 / 5');
    await act(async () => prev.click());
    await act(async () => next.click());
    expect(onPageChange).toHaveBeenNthCalledWith(1, 1);
    expect(onPageChange).toHaveBeenNthCalledWith(2, 3);
  });

  it('scrolls focused overflowing controls into view while ignoring Select portal options', async () => {
    await act(async () => {
      root.render(
        <PaginationBar
          page={1}
          total={30}
          totalPages={3}
          pageSize={10}
          pageSizeOptions={[10, 20]}
          sortValue="priority"
          sortLabel="Sort"
          sortOptions={[{ value: 'priority', label: 'Priority' }]}
          previousLabel="Previous"
          nextLabel="Next"
          rowsPerPageLabel="Rows"
          onPageChange={vi.fn()}
          onPageSizeChange={vi.fn()}
          onSortChange={vi.fn()}
        />,
      );
    });

    const bar = container.firstElementChild as HTMLElement;
    Object.defineProperties(bar, { clientWidth: { value: 120 }, scrollWidth: { value: 260 } });

    const next = [...container.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent === 'Next')!;
    const scrollNext = vi.fn();
    next.scrollIntoView = scrollNext;
    await act(async () => next.focus());
    expect(scrollNext).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' });

    const sortTrigger = container.querySelector<HTMLButtonElement>('button[aria-label="Sort: Priority"]')!;
    await act(async () => sortTrigger.click());
    const option = document.querySelector<HTMLButtonElement>('[role="option"]')!;
    const scrollOption = vi.fn();
    option.scrollIntoView = scrollOption;
    await act(async () => option.focus());
    expect(scrollOption).not.toHaveBeenCalled();
  });

  it('omits output when total is 0 and supports inline variant styles', async () => {
    await act(async () => {
      root.render(
        <PaginationBar
          page={1}
          total={0}
          totalPages={1}
          pageSize={10}
          pageSizeOptions={[10]}
          previousLabel="Previous"
          nextLabel="Next"
          rowsPerPageLabel="Rows"
          onPageChange={vi.fn()}
          onPageSizeChange={vi.fn()}
        />,
      );
    });
    expect(container.innerHTML).toBe('');

    await act(async () => {
      root.render(
        <PaginationBar
          variant="inline"
          page={1}
          total={5}
          totalPages={1}
          pageSize={10}
          pageSizeOptions={[10]}
          previousLabel="Previous"
          nextLabel="Next"
          rowsPerPageLabel="Rows"
          onPageChange={vi.fn()}
          onPageSizeChange={vi.fn()}
        />,
      );
    });
    expect(container.firstElementChild?.classList.contains(paginationStyles.inline)).toBe(true);

    const styleSource = readFileSync(resolve(process.cwd(), 'src/components/ui/PaginationBar.module.scss'), 'utf8');
    expect(styleSource).toMatch(/\.sortControl\s*\{[\s\S]*display:\s*inline-grid;/);
    expect(styleSource).toMatch(/\.sortSizer\s*\{[\s\S]*visibility:\s*hidden;[\s\S]*white-space:\s*nowrap;/);
    expect(styleSource).not.toContain(':global(button)');
  });
});
