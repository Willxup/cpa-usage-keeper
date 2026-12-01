import { forwardRef, useId, type ButtonHTMLAttributes, type ReactNode } from 'react';
import { PortalTooltip, usePortalTooltip } from './PortalTooltip';
import styles from './IconButton.module.scss';

export type IconButtonSize = 'xs' | 'sm' | 'md' | 'lg';
export type IconButtonVariant = 'ghost' | 'secondary' | 'subtle' | 'danger';

export interface IconButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'> {
  ariaLabel: string;
  size?: IconButtonSize;
  variant?: IconButtonVariant;
  tooltip?: string;
  children: ReactNode;
}

const SIZE_CLASS_MAP: Record<IconButtonSize, string> = {
  xs: styles.sizeXs,
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
};

const VARIANT_CLASS_MAP: Record<IconButtonVariant, string> = {
  ghost: styles.ghost,
  secondary: styles.secondary,
  subtle: styles.subtle,
  danger: styles.danger,
};

const IconButtonWithTooltip = forwardRef<HTMLButtonElement, IconButtonProps & { tooltip: string }>(
  function IconButtonWithTooltip(
    {
      ariaLabel,
      size = 'sm',
      variant = 'ghost',
      tooltip,
      className,
      type = 'button',
      disabled,
      onMouseEnter,
      onMouseLeave,
      onFocus,
      onBlur,
      onKeyDown,
      'aria-describedby': ariaDescribedBy,
      children,
      ...rest
    },
    ref,
  ) {
    const tooltipId = useId();
    const {
      tooltip: tooltipState,
      showOnMouseEnter,
      hideOnMouseLeave,
      showOnFocus,
      hideOnBlur,
      dismiss,
    } = usePortalTooltip();

    const classes = [styles.iconButton, SIZE_CLASS_MAP[size], VARIANT_CLASS_MAP[variant], className]
      .filter(Boolean)
      .join(' ');
    const describedBy = [ariaDescribedBy, tooltipState && !disabled ? tooltipId : undefined]
      .filter(Boolean)
      .join(' ') || undefined;

    return (
      <>
        <button
          {...rest}
          ref={ref}
          type={type}
          disabled={disabled}
          className={classes}
          aria-label={ariaLabel}
          aria-describedby={describedBy}
          onMouseEnter={(event) => {
            onMouseEnter?.(event);
            if (!disabled) showOnMouseEnter([tooltip], event.currentTarget);
          }}
          onMouseLeave={(event) => {
            onMouseLeave?.(event);
            hideOnMouseLeave(event.currentTarget);
          }}
          onFocus={(event) => {
            onFocus?.(event);
            if (!disabled) showOnFocus([tooltip], event.currentTarget);
          }}
          onBlur={(event) => {
            onBlur?.(event);
            hideOnBlur(event.currentTarget);
          }}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (event.key === 'Escape') dismiss();
          }}
        >
          {children}
        </button>
        <PortalTooltip tooltip={disabled ? null : tooltipState} id={tooltipId} />
      </>
    );
  },
);

export const IconButton = forwardRef<HTMLButtonElement, IconButtonProps>(function IconButton(props, ref) {
  if (props.tooltip) {
    return <IconButtonWithTooltip {...props} tooltip={props.tooltip} ref={ref} />;
  }

  const {
    ariaLabel,
    size = 'sm',
    variant = 'ghost',
    tooltip: _unusedTooltip,
    className,
    type = 'button',
    children,
    ...rest
  } = props;

  const classes = [styles.iconButton, SIZE_CLASS_MAP[size], VARIANT_CLASS_MAP[variant], className]
    .filter(Boolean)
    .join(' ');

  return (
    <button {...rest} ref={ref} type={type} className={classes} aria-label={ariaLabel}>
      {children}
    </button>
  );
});
