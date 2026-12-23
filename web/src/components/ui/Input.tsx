import { forwardRef, useId, type InputHTMLAttributes, type ReactNode } from 'react';
import { FormField } from './FormField';
import styles from './Input.module.scss';

export type InputSize = 'xs' | 'sm' | 'md' | 'lg';
export type InputVariant = 'default' | 'subtle';

export interface InputProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'size'> {
  label?: ReactNode;
  hint?: ReactNode;
  error?: ReactNode;
  srOnlyError?: boolean;
  size?: InputSize;
  variant?: InputVariant;
  invalid?: boolean;
  rightElement?: ReactNode;
  wrapperClassName?: string;
}

const SIZE_CLASS_MAP: Record<InputSize, string> = {
  xs: styles.sizeXs,
  sm: styles.sizeSm,
  md: styles.sizeMd,
  lg: styles.sizeLg,
};

const VARIANT_CLASS_MAP: Record<InputVariant, string> = {
  default: styles.variantDefault,
  subtle: styles.variantSubtle,
};

export const Input = forwardRef<HTMLInputElement, InputProps>(function Input(
  {
    label,
    hint,
    error,
    srOnlyError = false,
    size = 'md',
    variant = 'default',
    invalid,
    rightElement,
    wrapperClassName,
    className,
    id,
    'aria-describedby': ariaDescribedBy,
    'aria-invalid': ariaInvalidProp,
    ...rest
  },
  ref,
) {
  const generatedId = useId();
  const inputId = id ?? generatedId;
  const resolvedInvalid =
    Boolean(error) ||
    Boolean(invalid) ||
    ariaInvalidProp === true ||
    ariaInvalidProp === 'true';
  const ariaInvalidAttr =
    ariaInvalidProp !== undefined
      ? resolvedInvalid || ariaInvalidProp
      : error !== undefined || invalid !== undefined
        ? resolvedInvalid
        : undefined;

  const inputClasses = [
    styles.input,
    SIZE_CLASS_MAP[size],
    VARIANT_CLASS_MAP[variant],
    rightElement ? styles.hasRightElement : undefined,
    className,
  ]
    .filter(Boolean)
    .join(' ');

  const renderControl = (describedBy?: string) => {
    const mergedDescribedBy = [ariaDescribedBy, describedBy].filter(Boolean).join(' ') || undefined;
    const inputEl = (
      <input
        {...rest}
        ref={ref}
        id={id || label || hint || error ? inputId : undefined}
        className={inputClasses}
        aria-invalid={ariaInvalidAttr}
        aria-describedby={mergedDescribedBy}
      />
    );

    if (!rightElement) {
      return inputEl;
    }

    return (
      <div className={[styles.inputWrap, !label && !hint && !error ? wrapperClassName : undefined].filter(Boolean).join(' ')}>
        {inputEl}
        <div className={styles.rightElement}>{rightElement}</div>
      </div>
    );
  };

  if (!label && !hint && !error) {
    return renderControl();
  }

  return (
    <FormField
      as="label"
      id={inputId}
      htmlFor={inputId}
      label={label}
      hint={hint}
      error={error}
      srOnlyError={srOnlyError}
      invalid={resolvedInvalid}
      className={wrapperClassName}
    >
      {({ describedBy }) => renderControl(describedBy)}
    </FormField>
  );
});
