import type { HTMLAttributes } from 'react';
import styles from './Badge.module.scss';

export type BadgeVariant = 'neutral' | 'success' | 'warning' | 'danger' | 'info';
export type BadgeSize = 'sm' | 'md';

export interface BadgeProps extends HTMLAttributes<HTMLSpanElement> {
  variant?: BadgeVariant;
  size?: BadgeSize;
}

export function Badge({
  variant = 'neutral',
  size = 'sm',
  className,
  children,
  ...rest
}: BadgeProps) {
  const classes = [styles.badge, styles[variant], styles[size], className].filter(Boolean).join(' ');
  return (
    <span {...rest} data-variant={variant} className={classes}>
      {children}
    </span>
  );
}

export interface CountBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  active?: boolean;
}

export function CountBadge({ active = false, className, children, ...rest }: CountBadgeProps) {
  const classes = [styles.countBadge, active && styles.countBadgeActive, className]
    .filter(Boolean)
    .join(' ');
  return (
    <span {...rest} className={classes}>
      {children}
    </span>
  );
}
