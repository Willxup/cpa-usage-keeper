import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from './Button';
import { Modal, type ModalBodyPadding } from './Modal';
import styles from './ConfirmModal.module.scss';

export type ConfirmModalVariant = 'danger' | 'primary';

export interface ConfirmModalProps {
  open: boolean;
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  confirmText?: ReactNode;
  cancelText?: ReactNode;
  confirmVariant?: ConfirmModalVariant;
  confirmDisabled?: boolean;
  loading?: boolean;
  width?: number | string;
  className?: string;
  bodyClassName?: string;
  footerClassName?: string;
  bodyPadding?: ModalBodyPadding;
  closeDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}

/**
 * Keeper 通用二次确认弹窗：统一标题、说明/自定义内容区与底部取消/确认操作按钮。
 */
export function ConfirmModal({
  open,
  title,
  description,
  children,
  confirmText,
  cancelText,
  confirmVariant = 'danger',
  confirmDisabled = false,
  loading = false,
  width,
  className,
  bodyClassName,
  footerClassName,
  bodyPadding,
  closeDisabled,
  onConfirm,
  onClose,
}: ConfirmModalProps) {
  const { t } = useTranslation();
  const resolvedCloseDisabled = closeDisabled ?? loading;
  const resolvedCancelText = cancelText ?? t('common.cancel');
  const resolvedConfirmText = confirmText ?? t('common.confirm');

  return (
    <Modal
      open={open}
      title={title}
      onClose={resolvedCloseDisabled ? () => undefined : onClose}
      closeDisabled={resolvedCloseDisabled}
      width={width}
      className={className}
      bodyClassName={bodyClassName}
      footerClassName={footerClassName}
      bodyPadding={bodyPadding}
      footer={
        <>
          <Button
            type="button"
            variant="secondary"
            appearance="action"
            onClick={onClose}
            disabled={resolvedCloseDisabled}
          >
            {resolvedCancelText}
          </Button>
          <Button
            type="button"
            variant={confirmVariant}
            appearance="action"
            onClick={() => void onConfirm()}
            disabled={confirmDisabled || loading}
            loading={loading}
            aria-busy={loading || undefined}
          >
            {resolvedConfirmText}
          </Button>
        </>
      }
    >
      {description ? <p className={styles.description}>{description}</p> : null}
      {children}
    </Modal>
  );
}
