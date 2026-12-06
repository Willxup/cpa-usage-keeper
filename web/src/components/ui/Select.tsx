import React, {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode
} from 'react';
import { createPortal } from 'react-dom';
import { useAnchorPosition } from '@/hooks/useAnchorPosition';
import { useMediaQuery } from '@/hooks/useMediaQuery';
import { IconCheck, IconChevronDown, IconSearch } from './icons';
import { MenuScrollArea } from './MenuScrollArea';
import styles from './Select.module.scss';

export type SelectSize = 'sm' | 'md' | 'lg';
export type SelectVariant = 'default' | 'subtle' | 'ghost';

export interface SelectOption {
  value: string;
  label: string;
  triggerLabel?: string;
  suffix?: ReactNode;
  suffixAriaLabel?: string;
  disabled?: boolean;
}

export interface SelectProps {
  value: string;
  options: ReadonlyArray<SelectOption>;
  onChange: (value: string) => void;
  onOpen?: () => void;
  selectedOption?: SelectOption;
  placeholder?: string;
  className?: string;
  triggerClassName?: string;
  dropdownClassName?: string;
  size?: SelectSize;
  variant?: SelectVariant;
  disabled?: boolean;
  ariaLabel?: string;
  ariaInvalid?: boolean;
  dataAttributes?: Record<`data-${string}`, string | boolean>;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  fullWidth?: boolean;
  dropdownMinWidth?: number;
  renderValue?: (option: SelectOption | undefined) => ReactNode;
  showChevron?: boolean;
  id?: string;
  emptyText?: string;
  search?: {
    placeholder: string;
    noResultsText: string;
  };
}

const VIEWPORT_MARGIN = 8;
const DROPDOWN_OFFSET = 8;
const DROPDOWN_MAX_HEIGHT = 240;

const SIZE_CLASS_MAP: Record<SelectSize, string> = {
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
};

const VARIANT_CLASS_MAP: Record<SelectVariant, string> = {
  default: styles.variantDefault,
  subtle: styles.variantSubtle,
  ghost: styles.variantGhost,
};

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), max);

const findNextEnabledOptionIndex = (
  options: ReadonlyArray<SelectOption>,
  startIndex: number,
  direction: 1 | -1,
) => {
  if (options.length === 0) return -1;
  for (let offset = 1; offset <= options.length; offset += 1) {
    const index = (startIndex + direction * offset + options.length) % options.length;
    if (!options[index]?.disabled) {
      return index;
    }
  }
  return -1;
};

interface DropdownLayout {
  direction: 'down' | 'up';
  style: CSSProperties;
}

const resolveDropdownLayout = (rect: DOMRect, dropdownMinWidth?: number, touch = false): DropdownLayout => {
  const viewport = window.visualViewport;
  const viewportWidth = viewport?.width ?? window.innerWidth;
  const viewportHeight = viewport?.height ?? window.innerHeight;
  const viewportLeft = viewport?.offsetLeft ?? 0;
  const viewportTop = viewport?.offsetTop ?? 0;
  const availableWidth = Math.max(0, viewportWidth - VIEWPORT_MARGIN * 2);
  const width = Math.min(Math.max(rect.width, dropdownMinWidth ?? 0), availableWidth);
  const left = clamp(
    rect.left,
    viewportLeft + VIEWPORT_MARGIN,
    Math.max(viewportLeft + VIEWPORT_MARGIN, viewportLeft + viewportWidth - width - VIEWPORT_MARGIN)
  );
  const spaceBelow = viewportTop + viewportHeight - rect.bottom - VIEWPORT_MARGIN - DROPDOWN_OFFSET;
  const spaceAbove = rect.top - viewportTop - VIEWPORT_MARGIN - DROPDOWN_OFFSET;
  // 触屏优先在控件下方保留可滚动的选项区，空间不足时才向上展开。
  const direction: 'down' | 'up' =
    spaceBelow >= (touch ? 160 : DROPDOWN_MAX_HEIGHT) || spaceBelow >= spaceAbove ? 'down' : 'up';
  const maxHeight = Math.max(
    0,
    Math.min(DROPDOWN_MAX_HEIGHT, direction === 'down' ? spaceBelow : spaceAbove)
  );

  const style: CSSProperties = direction === 'down'
    ? {
        // 使用文档坐标，避开 Safari 可视视口平移时 fixed 元素额外偏移。
        position: 'absolute',
        top: window.scrollY + rect.bottom + DROPDOWN_OFFSET,
        left: window.scrollX + left,
        width,
        maxHeight
      }
    : {
        position: 'absolute',
        top: window.scrollY + rect.top - DROPDOWN_OFFSET,
        transform: 'translateY(-100%)',
        left: window.scrollX + left,
        width,
        maxHeight
      };

  return { direction, style };
};

const isModalOverlayTarget = (target: EventTarget | null): target is Element =>
  target instanceof Element && target.classList.contains('modal-overlay');

const formatTriggerAriaLabel = (label: string, valueText: string): string => {
  const trimmedLabel = label.trim();
  const trimmedValue = valueText.trim();
  if (!trimmedLabel || !trimmedValue) return trimmedLabel;
  if (
    trimmedLabel === trimmedValue
    || trimmedLabel.endsWith(`: ${trimmedValue}`)
    || trimmedLabel.endsWith(`:${trimmedValue}`)
    || trimmedLabel.endsWith(`：${trimmedValue}`)
  ) {
    return trimmedLabel;
  }
  return `${trimmedLabel}: ${trimmedValue}`;
};

export function Select({
  value,
  options,
  onChange,
  onOpen,
  selectedOption,
  placeholder,
  className,
  triggerClassName,
  dropdownClassName,
  size = 'md',
  variant = 'default',
  disabled = false,
  ariaLabel,
  ariaInvalid,
  dataAttributes,
  ariaLabelledBy,
  ariaDescribedBy,
  fullWidth = true,
  dropdownMinWidth,
  renderValue,
  showChevron = true,
  id,
  emptyText,
  search,
}: SelectProps) {
  const generatedId = useId();
  const selectId = id ?? generatedId;
  const listboxId = `${selectId}-listbox`;
  const valueId = `${selectId}-value`;
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(-1);
  const [keyboardOpen, setKeyboardOpen] = useState(false);
  const shouldScrollHighlightRef = useRef(true);
  const didAutoFocusSearchRef = useRef(false);
  const pointerInsideRef = useRef(false);
  const clearOverlaySuppressRef = useRef<(() => void) | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const [dropdownLayout, setDropdownLayout] = useState<DropdownLayout | null>(null);
  const isOpen = open && !disabled;
  const hasDropdownLayout = dropdownLayout !== null;
  const wasOpenRef = useRef(false);
  useEffect(() => {
    const newlyOpened = isOpen && !wasOpenRef.current;
    wasOpenRef.current = isOpen;
    if (newlyOpened) onOpen?.();
  }, [isOpen, onOpen]);
  const searchable = Boolean(search);
  const touch = useMediaQuery('(pointer: coarse)');
  const hasSearchQuery = searchable && searchQuery.trim().length > 0;
  // 搜索只缩小候选项，提交选择后才更新调用方的筛选值。
  const visibleOptions = useMemo(() => {
    const query = searchable ? searchQuery.trim().toLowerCase() : '';
    return query ? options.filter((option) => option.label.toLowerCase().includes(query)) : options;
  }, [options, searchable, searchQuery]);
  const openDropdown = useCallback((byKeyboard = false) => {
    shouldScrollHighlightRef.current = true;
    setSearchQuery('');
    setHighlightedIndex(-1);
    setKeyboardOpen(byKeyboard);
    setOpen(true);
  }, []);

  // 下拉展开时点弹窗遮罩只收起当前菜单，阻止同一次手势的 mousedown 穿透关闭外层 Modal。
  const suppressNextOverlayMouseDown = useCallback((overlay: Element) => {
    clearOverlaySuppressRef.current?.();
    let active = true;
    const cleanup = () => {
      if (!active) return;
      active = false;
      document.removeEventListener('mousedown', onMouseDown, true);
      document.removeEventListener('pointerdown', onNextPointerDown, true);
      window.clearTimeout(fallbackTimer);
      if (clearOverlaySuppressRef.current === cleanup) {
        clearOverlaySuppressRef.current = null;
      }
    };
    const onMouseDown = (event: MouseEvent) => {
      if (event.target === overlay) {
        event.preventDefault();
        event.stopPropagation();
      }
      cleanup();
    };
    const onNextPointerDown = () => cleanup();
    document.addEventListener('mousedown', onMouseDown, true);
    queueMicrotask(() => {
      if (active) {
        document.addEventListener('pointerdown', onNextPointerDown, true);
      }
    });
    const fallbackTimer = window.setTimeout(cleanup, 500);
    clearOverlaySuppressRef.current = cleanup;
  }, []);

  useEffect(() => () => {
    clearOverlaySuppressRef.current?.();
  }, []);

  useEffect(() => {
    if (!open || disabled) {
      pointerInsideRef.current = false;
      return;
    }
    let pointerResetTimer: number | null = null;
    const clearPointerInside = () => {
      pointerInsideRef.current = false;
      if (pointerResetTimer !== null) {
        window.clearTimeout(pointerResetTimer);
        pointerResetTimer = null;
      }
    };
    const restoreFocusFromDropdown = () => {
      if (dropdownRef.current?.contains(document.activeElement)) {
        triggerRef.current?.focus({ preventScroll: true });
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (target && (wrapRef.current?.contains(target) || dropdownRef.current?.contains(target))) {
        pointerInsideRef.current = true;
        if (pointerResetTimer !== null) window.clearTimeout(pointerResetTimer);
        pointerResetTimer = window.setTimeout(clearPointerInside, 400);
        return;
      }
      clearPointerInside();
      if (isModalOverlayTarget(target)) {
        suppressNextOverlayMouseDown(target);
        restoreFocusFromDropdown();
      }
      setOpen(false);
    };
    const handleMouseDown = (event: MouseEvent) => {
      if (isModalOverlayTarget(event.target)) {
        event.preventDefault();
        event.stopPropagation();
        restoreFocusFromDropdown();
        setOpen(false);
      }
    };
    document.addEventListener('pointerdown', handlePointerDown, true);
    document.addEventListener('pointerup', clearPointerInside, true);
    document.addEventListener('pointercancel', clearPointerInside, true);
    document.addEventListener('mousedown', handleMouseDown, true);
    return () => {
      clearPointerInside();
      document.removeEventListener('pointerdown', handlePointerDown, true);
      document.removeEventListener('pointerup', clearPointerInside, true);
      document.removeEventListener('pointercancel', clearPointerInside, true);
      document.removeEventListener('mousedown', handleMouseDown, true);
    };
  }, [disabled, open, suppressNextOverlayMouseDown]);

  // 桌面端展开带搜索的列表后自动聚焦弹层内搜索框，触屏保留选项列表避免误弹软键盘。
  useEffect(() => {
    if (!isOpen) {
      didAutoFocusSearchRef.current = false;
      return;
    }
    if (!hasDropdownLayout || !searchable || touch || didAutoFocusSearchRef.current) return;
    didAutoFocusSearchRef.current = true;
    searchInputRef.current?.focus({ preventScroll: true });
  }, [hasDropdownLayout, isOpen, searchable, touch]);

  const updateDropdownLayout = useCallback((rect: DOMRect) => {
    setDropdownLayout(resolveDropdownLayout(rect, dropdownMinWidth, touch));
  }, [dropdownMinWidth, touch]);
  useAnchorPosition(isOpen, wrapRef, updateDropdownLayout);

  const selectedIndex = useMemo(() => options.findIndex((option) => option.value === value), [options, value]);
  const visibleSelectedIndex = visibleOptions.findIndex((option) => option.value === value);
  const firstEnabledIndex = visibleOptions.findIndex((option) => !option.disabled);
  const selectedHighlightIndex =
    visibleSelectedIndex >= 0 && !visibleOptions[visibleSelectedIndex]?.disabled ? visibleSelectedIndex : -1;
  // 已有选中值时高亮选中项，Enter 可直接确认；未选择时只有键盘打开或输入筛选词才高亮首个可用项，
  // 避免鼠标点开时首项看起来像已选。
  const resolvedHighlightedIndex =
    highlightedIndex >= 0 && visibleOptions[highlightedIndex] && !visibleOptions[highlightedIndex].disabled
      ? highlightedIndex
      : hasSearchQuery
        ? firstEnabledIndex
        : selectedHighlightIndex >= 0
          ? selectedHighlightIndex
          : keyboardOpen
            ? firstEnabledIndex
            : -1;
  const selected = selectedIndex >= 0 ? options[selectedIndex] : selectedOption?.value === value ? selectedOption : undefined;
  const displayText = selected?.triggerLabel ?? selected?.label ?? placeholder ?? '';
  const isPlaceholder = !selected && placeholder;

  const commitSelection = useCallback(
    (nextIndex: number) => {
      const nextOption = visibleOptions[nextIndex];
      if (!nextOption || nextOption.disabled) return;
      triggerRef.current?.focus({ preventScroll: true });
      onChange(nextOption.value);
      setOpen(false);
      setHighlightedIndex(nextIndex);
    },
    [onChange, visibleOptions]
  );

  const moveHighlight = useCallback(
    (direction: 1 | -1) => {
      if (visibleOptions.length === 0) return;
      const startIndex = resolvedHighlightedIndex >= 0
        ? resolvedHighlightedIndex
        : visibleSelectedIndex >= 0
          ? visibleSelectedIndex
          : direction === 1
            ? -1
            : visibleOptions.length;
      const nextIndex = findNextEnabledOptionIndex(visibleOptions, startIndex, direction);
      if (nextIndex < 0) return;
      setHighlightedIndex(nextIndex);
    },
    [visibleOptions, resolvedHighlightedIndex, visibleSelectedIndex]
  );

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLButtonElement | HTMLInputElement>) => {
      if (disabled || event.nativeEvent.isComposing) return;
      const editingSearch = event.currentTarget instanceof HTMLInputElement;
      if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) shouldScrollHighlightRef.current = true;

      switch (event.key) {
        case 'ArrowDown':
          event.preventDefault();
          if (!isOpen) {
            openDropdown(true);
            return;
          }
          moveHighlight(1);
          return;
        case 'ArrowUp':
          event.preventDefault();
          if (!isOpen) {
            openDropdown(true);
            return;
          }
          moveHighlight(-1);
          return;
        case 'Home':
          if (editingSearch || !isOpen || visibleOptions.length === 0) return;
          event.preventDefault();
          setHighlightedIndex(0);
          return;
        case 'End':
          if (editingSearch || !isOpen || visibleOptions.length === 0) return;
          event.preventDefault();
          setHighlightedIndex(visibleOptions.length - 1);
          return;
        case 'Enter':
        case ' ': {
          if (editingSearch && event.key === ' ') return;
          event.preventDefault();
          if (!isOpen) {
            openDropdown(true);
            return;
          }
          if (resolvedHighlightedIndex >= 0) {
            commitSelection(resolvedHighlightedIndex);
          }
          return;
        }
        case 'Escape':
          if (!isOpen) return;
          event.preventDefault();
          // 嵌套在设置弹窗时，Esc 先关闭列表，下一次才交给父弹窗。
          event.stopPropagation();
          triggerRef.current?.focus({ preventScroll: true });
          setOpen(false);
          return;
        case 'Tab':
          if (searchable && isOpen) {
            if (event.currentTarget === triggerRef.current && !event.shiftKey) {
              event.preventDefault();
              searchInputRef.current?.focus({ preventScroll: true });
              return;
            }
            if (editingSearch) {
              // 弹层挂在 body portal 上，先归位焦点到触发按钮再交由浏览器按表单顺序跳转。
              triggerRef.current?.focus({ preventScroll: true });
              if (event.shiftKey) event.preventDefault();
            }
          }
          if (isOpen) setOpen(false);
          return;
        default:
          return;
      }
    },
    [commitSelection, disabled, isOpen, moveHighlight, openDropdown, searchable, visibleOptions.length, resolvedHighlightedIndex]
  );

  const scrollTargetIndex = resolvedHighlightedIndex >= 0 ? resolvedHighlightedIndex : visibleSelectedIndex;
  useEffect(() => {
    if (!isOpen || scrollTargetIndex < 0 || !shouldScrollHighlightRef.current) return;
    const highlightedOption = document.getElementById(`${selectId}-option-${scrollTargetIndex}`);
    const viewport = dropdownRef.current?.querySelector<HTMLElement>('[data-menu-scroll-viewport]');
    if (!highlightedOption || !viewport) return;
    // 只滚动菜单内部；scrollIntoView 会连带滚动页面，使 iOS 上的锚点跳动。
    const optionRect = highlightedOption.getBoundingClientRect();
    const viewportRect = viewport.getBoundingClientRect();
    if (optionRect.top < viewportRect.top) viewport.scrollTop += optionRect.top - viewportRect.top;
    else if (optionRect.bottom > viewportRect.bottom) viewport.scrollTop += optionRect.bottom - viewportRect.bottom;
  }, [dropdownLayout, isOpen, scrollTargetIndex, selectId, visibleOptions]);

  const optionButtons = isOpen && visibleOptions.map((opt, index) => {
    const active = opt.value === value;
    const highlighted = index === resolvedHighlightedIndex;
    return (
      <button
        key={opt.value}
        id={`${selectId}-option-${index}`}
        type="button"
        role="option"
        aria-selected={active}
        aria-disabled={opt.disabled || undefined}
        className={`${styles.option} ${active ? styles.optionActive : ''} ${highlighted ? styles.optionHighlighted : ''} ${opt.disabled ? styles.optionDisabled : ''}`.trim()}
        disabled={opt.disabled}
        tabIndex={searchable ? -1 : undefined}
        onMouseDown={searchable ? (event) => event.preventDefault() : undefined}
        onMouseEnter={opt.disabled ? undefined : () => {
          // 滚动时经过鼠标的选项只高亮，不反向触发自动滚动。
          shouldScrollHighlightRef.current = false;
          setHighlightedIndex(index);
        }}
        onKeyDown={handleKeyDown}
        onClick={opt.disabled ? undefined : () => commitSelection(index)}
      >
        <span className={styles.optionLabel}>{opt.label}</span>
        {opt.suffix ? (
          <span className={styles.optionSuffix} aria-label={opt.suffixAriaLabel}>
            {opt.suffix}
          </span>
        ) : active ? (
          <span className={styles.optionCheck} aria-hidden="true">
            <IconCheck size={13} />
          </span>
        ) : null}
      </button>
    );
  });

  const sizeClass = SIZE_CLASS_MAP[size];
  const variantClass = VARIANT_CLASS_MAP[variant];
  const triggerClasses = [styles.trigger, sizeClass, variantClass, triggerClassName].filter(Boolean).join(' ');
  const searchInputClasses = touch
    ? [styles.trigger, styles.searchInput, styles.touchSearchInput].join(' ')
    : [styles.searchInput, styles.popoverSearchInput].join(' ');
  const resolvedEmptyText = emptyText ?? search?.noResultsText;

  const searchField = search ? (
    <div className={touch ? styles.touchSearchField : styles.searchField}>
      {!touch ? (
        <span className={styles.searchLeadingIcon} aria-hidden="true">
          <IconSearch size={13} />
        </span>
      ) : null}
      <input
        ref={searchInputRef}
        id={`${selectId}-search`}
        className={searchInputClasses}
        type="text"
        role="combobox"
        aria-label={search.placeholder}
        aria-autocomplete="list"
        aria-expanded={isOpen}
        aria-controls={isOpen ? listboxId : undefined}
        aria-activedescendant={isOpen && resolvedHighlightedIndex >= 0 ? `${selectId}-option-${resolvedHighlightedIndex}` : undefined}
        placeholder={search.placeholder}
        value={searchQuery}
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        disabled={disabled}
        onChange={(event) => {
          shouldScrollHighlightRef.current = true;
          setSearchQuery(event.target.value);
          setHighlightedIndex(-1);
          setOpen(true);
        }}
        onBlur={(event) => {
          if (pointerInsideRef.current) return;
          if (touch && !event.relatedTarget) return;
          if (!dropdownRef.current?.contains(event.relatedTarget) && !wrapRef.current?.contains(event.relatedTarget)) {
            setOpen(false);
          }
        }}
        onKeyDown={handleKeyDown}
      />
    </div>
  ) : null;

  const dropdown =
    isOpen && dropdownLayout
      ? (
          <div
            ref={dropdownRef}
            className={`${styles.dropdown} ${dropdownClassName ?? ''}`.trim()}
            data-select-dropdown="true"
            data-placement={dropdownLayout.direction}
            id={searchable ? undefined : listboxId}
            role={searchable ? undefined : 'listbox'}
            aria-label={searchable ? undefined : ariaLabel}
            aria-labelledby={searchable || ariaLabel ? undefined : ariaLabelledBy}
            style={dropdownLayout.style}
          >
            {searchField}
            <MenuScrollArea
              id={searchable ? listboxId : undefined}
              role={searchable ? 'listbox' : undefined}
              ariaLabel={searchable ? ariaLabel : undefined}
              ariaLabelledBy={searchable && !ariaLabel ? ariaLabelledBy : undefined}
            >
              {optionButtons}
            </MenuScrollArea>
            {resolvedEmptyText && visibleOptions.length === 0 ? (
              <div role="status" className={styles.noResults}>{resolvedEmptyText}</div>
            ) : null}
          </div>
        )
      : null;

  const fallbackAriaLabel = ariaLabel ?? (ariaLabelledBy ? undefined : search?.placeholder);
  const triggerAriaLabel = fallbackAriaLabel ? formatTriggerAriaLabel(fallbackAriaLabel, displayText) : undefined;
  const triggerAriaLabelledBy = ariaLabel ? undefined : (ariaLabelledBy ? `${ariaLabelledBy} ${valueId}` : undefined);

  return (
    <>
      <div
        className={`${styles.wrap} ${fullWidth ? styles.wrapFullWidth : ''} ${className ?? ''}`}
        ref={wrapRef}
      >
        <button
          ref={triggerRef}
          id={selectId}
          type="button"
          className={triggerClasses}
          onClick={disabled ? undefined : () => (isOpen ? setOpen(false) : openDropdown(false))}
          onKeyDown={handleKeyDown}
          aria-haspopup="listbox"
          aria-expanded={isOpen}
          aria-controls={isOpen ? listboxId : undefined}
          aria-activedescendant={
            isOpen && resolvedHighlightedIndex >= 0
              ? `${selectId}-option-${resolvedHighlightedIndex}`
              : undefined
          }
          {...dataAttributes}
          aria-invalid={ariaInvalid}
          aria-label={triggerAriaLabel}
          aria-labelledby={triggerAriaLabelledBy}
          aria-describedby={ariaDescribedBy}
          disabled={disabled}
        >
          <span id={valueId} className={`${styles.triggerText} ${isPlaceholder ? styles.placeholder : ''}`}>
            {renderValue ? renderValue(selected) : displayText}
          </span>
          {showChevron && (
            <span className={styles.triggerIcon} aria-hidden="true">
              <IconChevronDown size={14} />
            </span>
          )}
        </button>
      </div>
      {dropdown && (typeof document === 'undefined' ? dropdown : createPortal(dropdown, document.body))}
    </>
  );
}
