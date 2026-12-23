import { useEffect, useRef } from 'react';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import type { usePortalTooltip } from '@/components/ui/PortalTooltip';
import { IconGitBranch } from '@/components/ui/icons';
import { resolveSessionClientBrand } from '@/lib/brands';
import type { UsageSession } from '@/lib/types';
import brandStyles from '@/components/ProviderBrandIcon.module.scss';

function ClientAvatar({ id, size }: { id?: string; size: number }) {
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
