import { useMemo } from 'react';
import { Select } from './Select';
import styles from './PaginationBar.module.scss';

export type PaginationBarVariant = 'bar' | 'inline';

export interface PaginationBarProps {
  page: number;
  total?: number;
  totalPages: number;
  pageSize: number;
  pageSizeOptions: readonly number[];
  sortValue?: string;
  sortOptions?: ReadonlyArray<{ value: string; label: string }>;
  sortLabel?: string;
  previousLabel: string;
  nextLabel: string;
  rowsPerPageLabel: string;
  onPageChange: (page: number) => void;
  onPageSizeChange: (pageSize: number) => void;
  onSortChange?: (sort: string) => void;
  variant?: PaginationBarVariant;
  className?: string;
  controlsClassName?: string;
  sortSizerAttributes?: Readonly<Record<string, string>>;
}

/**
 * Keeper 通用分页栏：内建窄屏焦点自动滚入、排序宽度测量器与 subtle sm Select。
 */
export function PaginationBar({
  page,
  total,
  totalPages,
  pageSize,
  pageSizeOptions,
  sortValue,
  sortOptions,
  sortLabel,
  previousLabel,
  nextLabel,
  rowsPerPageLabel,
  onPageChange,
  onPageSizeChange,
  onSortChange,
  variant = 'bar',
  className,
  controlsClassName,
  sortSizerAttributes,
}: PaginationBarProps) {
  const pageSizeSelectOptions = useMemo(
    () => pageSizeOptions.map((option) => ({ value: String(option), label: String(option) })),
    [pageSizeOptions],
  );

  if (total === 0) {
    return null;
  }

  const selectedSortLabel = sortOptions?.find((option) => option.value === sortValue)?.label;
  const rootClasses = [styles.root, styles[variant], className ?? ''].filter(Boolean).join(' ');
  const controlsClasses = [styles.controls, controlsClassName ?? ''].filter(Boolean).join(' ');

  return (
    <div
      className={rootClasses}
      onFocusCapture={(event) => {
        // 局部滚动条的边缘按钮需完整可见；Select 的 portal 焦点不属于此滚动容器。
        const bar = event.currentTarget;
        if (bar.contains(event.target) && bar.scrollWidth > bar.clientWidth) {
          event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        }
      }}
    >
      <div className={controlsClasses}>
        {sortOptions && sortOptions.length > 0 && sortLabel && onSortChange ? (
          <div className={styles.controlGroup}>
            <span>{sortLabel}</span>
            <div className={styles.sortControl}>
              <span
                className={styles.sortSizer}
                data-pagination-sort-sizer="true"
                aria-hidden="true"
                {...sortSizerAttributes}
              >
                {sortOptions.map((option) => (
                  <span key={option.value}>{option.label}</span>
                ))}
              </span>
              <Select
                value={sortValue ?? ''}
                options={[...sortOptions]}
                onChange={onSortChange}
                size="sm"
                variant="subtle"
                className={`${styles.select} ${styles.sortSelect}`}
                triggerClassName={styles.selectTrigger}
                ariaLabel={selectedSortLabel ? `${sortLabel}: ${selectedSortLabel}` : sortLabel}
                fullWidth
                dropdownMinWidth={180}
              />
            </div>
          </div>
        ) : null}

        <div className={styles.controlGroup}>
          <span>{rowsPerPageLabel}</span>
          <Select
            value={String(pageSize)}
            options={pageSizeSelectOptions}
            onChange={(value) => onPageSizeChange(Number(value))}
            size="sm"
            variant="subtle"
            className={`${styles.select} ${styles.pageSizeSelect}`}
            triggerClassName={styles.selectTrigger}
            ariaLabel={`${rowsPerPageLabel}: ${pageSize}`}
            fullWidth={false}
            dropdownMinWidth={72}
          />
        </div>

        <button
          type="button"
          className={styles.navButton}
          onClick={() => onPageChange(page - 1)}
          disabled={page <= 1}
        >
          {previousLabel}
        </button>
        <span className={styles.page}>
          {page} / {totalPages}
        </span>
        <button
          type="button"
          className={styles.navButton}
          onClick={() => onPageChange(page + 1)}
          disabled={page >= totalPages}
        >
          {nextLabel}
        </button>
      </div>
    </div>
  );
}
