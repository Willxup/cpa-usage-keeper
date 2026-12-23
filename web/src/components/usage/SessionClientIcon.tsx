import { useEffect, useRef } from 'react';
import cindyIcon from '@/assets/icons/cindy.svg';
import orcaIcon from '@/assets/icons/orca.svg';
import t3CodeIcon from '@/assets/icons/t3-code.svg';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import type { usePortalTooltip } from '@/components/ui/PortalTooltip';
import { IconGitBranch } from '@/components/ui/icons';
import { resolveSessionClientBrand } from '@/lib/brands';
import type { UsageSession } from '@/lib/types';
import brandStyles from '@/components/ProviderBrandIcon.module.scss';

// 工作台使用独立头像，不把它们注册为模型或凭证的供应商品牌。
const workbenchAvatars: Readonly<Record<string, string>> = {
  't3-code': t3CodeIcon,
  orca: orcaIcon,
  cindy: cindyIcon,
};

function ClientAvatar({ id, size }: { id?: string; size: number }) {
  if (id && Object.hasOwn(workbenchAvatars, id)) {
    return <img className={brandStyles.providerBrandIconAvatar} src={workbenchAvatars[id]} alt="" width={size} height={size} />;
  }
  const brand = resolveSessionClientBrand(id);
  return brand ? <ProviderBrandIcon brand={brand} size={size} /> : <IconGitBranch size={size} />;
}

export type SessionTooltipActions = Pick<ReturnType<typeof usePortalTooltip>,
  'showOnMouseEnter' | 'hideOnMouseLeave' | 'showOnFocus' | 'hideOnBlur' | 'dismiss'>;

export function SessionClientIcon({ client, fallbackLabel, size = 20, tooltipActions }: {
  client: UsageSession['client'];
  fallbackLabel: string;
  size?: number;
  tooltipActions: SessionTooltipActions;
}) {
  const label = client?.name || fallbackLabel;
  const iconRef = useRef<HTMLSpanElement>(null);
  const { showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = tooltipActions;

  useEffect(() => {
    const icon = iconRef.current;
    return () => {
      if (!icon) return;
      hideOnMouseLeave(icon);
      hideOnBlur(icon);
    };
  }, [label, hideOnMouseLeave, hideOnBlur]);

  return (
    <span
      ref={iconRef}
      className={brandStyles.providerBrandIcon}
      role="img"
      aria-label={label}
      tabIndex={0}
      onMouseEnter={(event) => showOnMouseEnter([label], event.currentTarget)}
      onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
      onFocus={(event) => showOnFocus([label], event.currentTarget)}
      onBlur={(event) => hideOnBlur(event.currentTarget)}
      onKeyDown={(event) => { if (event.key === 'Escape') dismiss(); }}
    >
      <ClientAvatar id={client?.id} size={size} />
    </span>
  );
}
