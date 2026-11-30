import { forwardRef, useCallback, useRef } from 'react';
import { IconSearch, IconX } from './icons';
import styles from './SearchInput.module.scss';

export type SearchInputSize = 'sm' | 'md' | 'lg';

export interface SearchInputProps {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  size?: SearchInputSize;
  clearable?: boolean;
  clearLabel?: string;
  disabled?: boolean;
  fullWidth?: boolean;
  ariaLabel?: string;
  className?: string;
  id?: string;
}

const SIZE_CLASS_MAP: Record<SearchInputSize, string> = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
};

export const SearchInput = forwardRef<HTMLInputElement, SearchInputProps>(function SearchInput(
  {
    value,
    placeholder,
    onChange,
    size = 'md',
    clearable = false,
    clearLabel = 'Clear',
    disabled = false,
    fullWidth = false,
    ariaLabel,
    className,
    id,
  },
  ref,
) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const setInputRef = useCallback(
    (node: HTMLInputElement | null) => {
      inputRef.current = node;
      if (typeof ref === 'function') {
        ref(node);
      } else if (ref) {
        ref.current = node;
      }
    },
    [ref],
  );

  const showClear = clearable && value.length > 0 && !disabled;
  const wrapperClasses = [
    styles.search,
    SIZE_CLASS_MAP[size],
    fullWidth ? styles.fullWidth : undefined,
    disabled ? styles.disabled : undefined,
    clearable ? styles.clearable : undefined,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={wrapperClasses}
      onClick={(event) => {
        if (disabled) return;
        if ((event.target as HTMLElement).closest('button')) return;
        inputRef.current?.focus();
      }}
    >
      <IconSearch size={17} aria-hidden="true" />
      <input
        ref={setInputRef}
        id={id}
        type="search"
        value={value}
        placeholder={placeholder}
        aria-label={ariaLabel ?? placeholder}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
      {showClear ? (
        <button
          type="button"
          className={styles.clearButton}
          aria-label={clearLabel}
          onClick={() => {
            onChange('');
            inputRef.current?.focus({ preventScroll: true });
          }}
        >
          <IconX size={13} aria-hidden="true" />
        </button>
      ) : null}
    </div>
  );
});
