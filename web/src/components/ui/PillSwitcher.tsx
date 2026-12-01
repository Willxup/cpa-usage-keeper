import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { PortalTooltip, usePortalTooltip } from './PortalTooltip';
import styles from './PillSwitcher.module.scss';

export type PillSwitcherVariant = 'toolbar' | 'compact' | 'text' | 'icon';

export interface PillSwitcherOption<T extends string> {
  value: T;
  label?: ReactNode;
  icon?: ReactNode;
  ariaLabel?: string;
  tooltipLabel?: string;
  ariaInvalid?: boolean;
  disabled?: boolean;
  title?: string;
  dataAttributes?: Readonly<Record<string, string | number | boolean | undefined>>;
}

export interface PillSwitcherProps<T extends string> {
  options: readonly PillSwitcherOption<T>[];
  value: T | null | undefined;
  onChange: (value: T) => void;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  variant?: PillSwitcherVariant;
  className?: string;
  optionClassName?: string;
  activeOptionClassName?: string;
}

/**
 * Keeper 通用胶囊分段切换器：统一文本/紧凑/图标三种分段切换形态与纯白主题边界。
 */
export function PillSwitcher<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
  ariaLabelledBy,
  variant = 'toolbar',
  className,
  optionClassName,
  activeOptionClassName,
}: PillSwitcherProps<T>) {
  const isIconVariant = variant === 'icon';
  const styleVariant = variant === 'text' ? 'toolbar' : variant;
  const tooltipId = useId();
  const pointerFocusRef = useRef(false);
  const hoverValueRef = useRef<T | null>(null);
  const focusValueRef = useRef<T | null>(null);
  const [activeTooltipValue, setActiveTooltipValue] = useState<T | null>(null);
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = usePortalTooltip();

  useEffect(() => {
    if (!tooltip) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        hoverValueRef.current = null;
        focusValueRef.current = null;
        setActiveTooltipValue(null);
        dismiss();
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [tooltip, dismiss]);

  const rootClassName = [
    styles[styleVariant],
    className ?? '',
  ].filter(Boolean).join(' ');

  return (
    <>
      <div
        className={rootClassName}
        role="group"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
      >
        {options.map((option) => {
          const isActive = value === option.value;
          const tooltipText =
            option.tooltipLabel ??
            (isIconVariant
              ? option.ariaLabel ?? (typeof option.label === 'string' ? option.label : undefined)
              : undefined);
          const resolvedAriaLabel = option.ariaLabel ?? (isIconVariant ? tooltipText : undefined);

          const buttonClassName = [
            styles.option,
            optionClassName ?? '',
            isActive ? styles.active : '',
            isActive && activeOptionClassName ? activeOptionClassName : '',
          ].filter(Boolean).join(' ');

          const extraAttributes: Record<string, string | number | boolean | undefined> = {};
          if (option.dataAttributes) {
            for (const [key, attrValue] of Object.entries(option.dataAttributes)) {
              if (attrValue !== undefined) extraAttributes[key] = attrValue;
            }
          }

          return (
            <button
              key={option.value}
              type="button"
              disabled={option.disabled}
              title={option.title}
              aria-label={resolvedAriaLabel}
              aria-describedby={tooltip && activeTooltipValue === option.value ? tooltipId : undefined}
              aria-invalid={option.ariaInvalid}
              className={buttonClassName}
              onPointerEnter={(event) => {
                if (!tooltipText || event.pointerType === 'touch') return;
                hoverValueRef.current = option.value;
                setActiveTooltipValue(option.value);
                showOnMouseEnter([tooltipText], event.currentTarget);
              }}
              onPointerLeave={(event) => {
                if (!tooltipText) return;
                if (hoverValueRef.current === option.value) {
                  hoverValueRef.current = null;
                }
                setActiveTooltipValue(hoverValueRef.current ?? focusValueRef.current);
                hideOnMouseLeave(event.currentTarget);
              }}
              onPointerDown={() => {
                // 区分指针点击与键盘聚焦，点击时立即关闭浮层避免遮挡。
                pointerFocusRef.current = true;
                if (!tooltipText) return;
                hoverValueRef.current = null;
                focusValueRef.current = null;
                setActiveTooltipValue(null);
                dismiss();
              }}
              onFocus={(event) => {
                if (!tooltipText || pointerFocusRef.current) return;
                focusValueRef.current = option.value;
                setActiveTooltipValue(hoverValueRef.current ?? option.value);
                showOnFocus([tooltipText], event.currentTarget);
              }}
              onBlur={(event) => {
                pointerFocusRef.current = false;
                if (!tooltipText) return;
                if (focusValueRef.current === option.value) {
                  focusValueRef.current = null;
                }
                setActiveTooltipValue(hoverValueRef.current ?? focusValueRef.current);
                hideOnBlur(event.currentTarget);
              }}
              onClick={() => {
                pointerFocusRef.current = false;
                if (tooltipText) {
                  hoverValueRef.current = null;
                  focusValueRef.current = null;
                  setActiveTooltipValue(null);
                  dismiss();
                }
                onChange(option.value);
              }}
              {...extraAttributes}
              aria-pressed={isActive}
            >
              {isIconVariant ? (option.icon ?? option.label) : (
                <>
                  {option.icon}
                  {option.label}
                </>
              )}
            </button>
          );
        })}
      </div>
      <PortalTooltip tooltip={tooltip} id={tooltipId} />
    </>
  );
}
