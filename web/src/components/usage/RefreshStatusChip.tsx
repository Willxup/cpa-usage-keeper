import { useTranslation } from 'react-i18next';
import { StatusChip } from '@/components/ui/StatusChip';
import { ApiError } from '@/lib/api';

export type RefreshStatus = 'failed' | 'busy';

// 是否有旧数据只影响卡片内容。工具栏始终使用同一个失败状态，费用重算优先，401 交给登录流程。
export function resolveRefreshStatus(errors: (string | Error | undefined)[]): RefreshStatus | null {
  if (errors.includes('COSTS_BUSY')) return 'busy';
  const failed = errors.some(error => error && error !== 'AUTH_REQUIRED' && !(error instanceof ApiError && error.status === 401));
  return failed ? 'failed' : null;
}

export function RefreshStatusChip({ status }: { status: RefreshStatus }) {
  const { t } = useTranslation();
  return status === 'busy'
    ? <StatusChip tone="info" label={t('notification.costs_updating')} />
    : <StatusChip tone="warning" label={t('notification.refresh_failed')} />;
}
