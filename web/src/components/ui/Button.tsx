import { forwardRef, type ButtonHTMLAttributes, type PropsWithChildren } from 'react';
import styles from './Button.module.scss';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'xs' | 'sm' | 'md';
export type ButtonAppearance = 'default' | 'action' | 'ghost';
export type ButtonElevation = 'flat' | 'raised';

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  appearance?: ButtonAppearance;
  elevation?: ButtonElevation;
  fullWidth?: boolean;
  loading?: boolean;
}

const VARIANT_CLASS_MAP: Record<ButtonVariant, string> = {
  primary: styles.primary,
  secondary: styles.secondary,
  ghost: styles.ghost,
  danger: styles.danger,
};

const SIZE_CLASS_MAP: Record<ButtonSize, string> = {
  xs: styles.sizeXs,
  sm: styles.sizeSm,
  md: styles.sizeMd,
};

export const Button = forwardRef<HTMLButtonElement, PropsWithChildren<ButtonProps>>(function Button(
  {
    children,
    variant = 'primary',
    size = 'sm',
    appearance = 'default',
    elevation,
    fullWidth = false,
    loading = false,
    className = '',
    disabled,
    ...rest
  },
  ref,
) {
  const hasChildren = children !== null && children !== undefined && children !== false;
  const resolvedElevation: ButtonElevation =
    elevation ?? (appearance === 'action' && variant !== 'danger' ? 'raised' : 'flat');

  // 保留语义类钩子兼容存量单测与待迁样式；实际外观完全由 Button.module.scss 驱动。
  const classes = [
    'btn',
    `btn-${variant}`,
    appearance === 'action' ? 'btn-action' : appearance === 'ghost' ? 'btn-appearance-ghost' : '',
    size === 'sm' ? 'btn-sm' : '',
    fullWidth ? 'btn-full' : '',
    styles.button,
    VARIANT_CLASS_MAP[variant],
    appearance === 'ghost' ? styles.appearanceGhost : '',
    SIZE_CLASS_MAP[size],
    resolvedElevation === 'raised' ? styles.raised : styles.flat,
    fullWidth ? styles.fullWidth : '',
    className,
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button ref={ref} className={classes} disabled={disabled || loading} {...rest}>
      {loading && <span className="loading-spinner" aria-hidden="true" />}
      {hasChildren && <span>{children}</span>}
    </button>
  );
});
