import type { ReactNode } from 'react';
import { CountBadge } from './Badge';
import styles from './FilterPillBar.module.scss';

export interface FilterPillBarOption<T extends string> {
  key: T;
  label: ReactNode;
  icon?: ReactNode;
  count?: ReactNode;
  disabled?: boolean;
  title?: string;
}

export interface FilterPillBarProps<T extends string> {
  options: readonly FilterPillBarOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  wrap?: boolean;
}

/**
 * Keeper 通用胶囊筛选栏：统一“可选前置图标 + 标签 + CountBadge”筛选交互与三主题边界。
 */
export function FilterPillBar<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  className,
  wrap = false,
}: FilterPillBarProps<T>) {
  if (options.length === 0) {
    return null;
  }

  const rootClasses = [styles.bar, wrap ? styles.wrap : '', className ?? ''].filter(Boolean).join(' ');

  return (
    <div className={rootClasses} role="toolbar" aria-label={ariaLabel}>
      {options.map((option) => {
        const selected = value === option.key;
        const buttonClasses = [styles.button, selected ? styles.active : ''].filter(Boolean).join(' ');
        return (
          <button
            key={option.key}
            type="button"
            className={buttonClasses}
            aria-pressed={selected}
            disabled={option.disabled}
            title={option.title}
            onClick={() => onChange(option.key)}
          >
            {option.icon ? <span className={styles.iconFrame}>{option.icon}</span> : null}
            <span className={styles.label}>{option.label}</span>
            {option.count !== undefined ? <CountBadge active={selected}>{option.count}</CountBadge> : null}
          </button>
        );
      })}
    </div>
  );
}
