import {
  cloneElement,
  isValidElement,
  useId,
  type HTMLAttributes,
  type ReactElement,
  type ReactNode,
} from 'react';
import styles from './FormField.module.scss';

export type FormFieldAs = 'label' | 'div' | 'group';

export interface FormFieldRenderProps {
  controlId: string;
  labelId: string;
  describedBy?: string;
  invalid: boolean;
}

export interface FormFieldProps extends Omit<HTMLAttributes<HTMLDivElement>, 'children'> {
  as?: FormFieldAs;
  label?: ReactNode;
  labelClassName?: string;
  htmlFor?: string;
  id?: string;
  hint?: ReactNode;
  error?: ReactNode;
  srOnlyError?: boolean;
  invalid?: boolean;
  children: ReactNode | ((props: FormFieldRenderProps) => ReactNode);
}

interface ChildControlProps {
  id?: string;
  ariaLabel?: string;
  ariaLabelledBy?: string;
  ariaDescribedBy?: string;
  ariaInvalid?: boolean;
  'aria-label'?: string;
  'aria-labelledby'?: string;
  'aria-describedby'?: string;
  'aria-invalid'?: boolean | 'true' | 'false';
}

const mergeIds = (...ids: Array<string | undefined>): string | undefined => {
  const unique = Array.from(
    new Set(
      ids
        .flatMap((value) => (value ? value.split(/\s+/) : []))
        .filter(Boolean),
    ),
  );
  return unique.length > 0 ? unique.join(' ') : undefined;
};

export function FormField({
  as = 'div',
  label,
  labelClassName,
  htmlFor,
  id,
  hint,
  error,
  srOnlyError = false,
  invalid = false,
  className,
  children,
  ...rest
}: FormFieldProps) {
  const generatedId = useId();
  const baseId = id ?? generatedId;
  const labelId = `${baseId}-label`;
  const hintId = hint ? `${baseId}-hint` : undefined;
  const errorId = error ? `${baseId}-error` : undefined;
  const describedBy = mergeIds(errorId, hintId);
  const resolvedInvalid = Boolean(error) || invalid;

  const elementChild = isValidElement<ChildControlProps>(children) ? children : null;
  const resolvedControlId =
    htmlFor ??
    (as === 'label' && typeof elementChild?.props.id === 'string' ? elementChild.props.id : undefined) ??
    baseId;

  const renderControl = (): ReactNode => {
    if (typeof children === 'function') {
      return children({
        controlId: resolvedControlId,
        labelId,
        describedBy,
        invalid: resolvedInvalid,
      });
    }

    if (!elementChild || as === 'group') {
      return children;
    }

    const childProps = elementChild.props;
    const isIntrinsic = typeof elementChild.type === 'string';

    // `as="label"` 只在调用方未显式传 `htmlFor` 时自动补齐控件 id 与描述关联。
    if (as === 'label') {
      if (htmlFor) {
        return children;
      }
      const nextProps: Partial<ChildControlProps> = {};
      if (!childProps.id) {
        nextProps.id = resolvedControlId;
      }
      if (describedBy) {
        nextProps['aria-describedby'] = mergeIds(childProps['aria-describedby'], describedBy);
      }
      if (resolvedInvalid && childProps['aria-invalid'] === undefined) {
        nextProps['aria-invalid'] = true;
      }
      return Object.keys(nextProps).length > 0
        ? cloneElement(elementChild as ReactElement<ChildControlProps>, nextProps)
        : children;
    }

    // `as="div"` 用于 <Select> 等非原生控件，避免 <label> 点击重开下拉列表；
    // 若子控件已有更具体的显式 ariaLabel，则不以标题覆盖。
    const hasExplicitAriaLabel = Boolean(childProps.ariaLabel || childProps['aria-label']);
    const nextProps: Partial<ChildControlProps> = {};

    if (isIntrinsic) {
      if (label && !hasExplicitAriaLabel && !childProps['aria-labelledby']) {
        nextProps['aria-labelledby'] = labelId;
      }
      if (describedBy) {
        nextProps['aria-describedby'] = mergeIds(childProps['aria-describedby'], describedBy);
      }
      if (resolvedInvalid && childProps['aria-invalid'] === undefined) {
        nextProps['aria-invalid'] = true;
      }
    } else {
      if (label && !hasExplicitAriaLabel && !childProps.ariaLabelledBy) {
        nextProps.ariaLabelledBy = labelId;
      }
      if (describedBy) {
        nextProps.ariaDescribedBy = mergeIds(childProps.ariaDescribedBy, describedBy);
      }
      if (resolvedInvalid && childProps.ariaInvalid === undefined) {
        nextProps.ariaInvalid = true;
      }
    }

    return Object.keys(nextProps).length > 0
      ? cloneElement(elementChild as ReactElement<ChildControlProps>, nextProps)
      : children;
  };

  const fieldClasses = [styles.field, className].filter(Boolean).join(' ');
  const labelClasses = [styles.label, labelClassName].filter(Boolean).join(' ');

  return (
    <div
      {...rest}
      className={fieldClasses}
      role={as === 'group' ? 'group' : rest.role}
      aria-labelledby={as === 'group' && label ? mergeIds(rest['aria-labelledby'], labelId) : rest['aria-labelledby']}
      aria-describedby={as === 'group' ? mergeIds(rest['aria-describedby'], describedBy) : rest['aria-describedby']}
    >
      {label ? (
        as === 'label' ? (
          <label id={labelId} htmlFor={resolvedControlId} className={labelClasses}>
            {label}
          </label>
        ) : (
          <span id={labelId} className={labelClasses}>
            {label}
          </span>
        )
      ) : null}
      {renderControl()}
      {hint ? (
        <div id={hintId} className={styles.hint}>
          {hint}
        </div>
      ) : null}
      {error ? (
        <div id={errorId} className={srOnlyError ? styles.srOnly : styles.error} role={srOnlyError ? undefined : 'alert'}>
          {error}
        </div>
      ) : null}
    </div>
  );
}
