import { useEffect, useRef } from 'react';
import { ProviderBrandIcon, type ProviderBrandIconKey } from '@/components/ProviderBrandIcon';
import type { usePortalTooltip } from '@/components/ui/PortalTooltip';
import { IconGitBranch } from '@/components/ui/icons';
import type { UsageSession } from '@/lib/types';
import brandStyles from '@/components/ProviderBrandIcon.module.scss';

// 明确品牌归属，不根据请求模型/供应商推断客户端。Zed/Continue/T3 Code 无 Lobe 资源，保留名称并回退。
const clientBrands: Readonly<Record<string, ProviderBrandIconKey>> = {
  antigravity: 'antigravity',
  cdpa: 'cdpa',
  'claude-code': 'claude',
  codex: 'codex',
  'codex-cli': 'codex',
  codebuddy: 'codebuddy',
  codegeex: 'zai',
  'gemini-cli': 'gemini',
  'grok-build': 'xai',
  'qwen-code': 'qwen',
  opencode: 'opencode',
  cline: 'cline',
  'roo-code': 'roocode',
  'kimi-cli': 'kimi',
  pi: 'pi',
  'deepseek-harness': 'deepseek',
  'github-copilot-chat': 'githubcopilot',
  workbuddy: 'workbuddy',
  zcode: 'zai',
};

export type SessionTooltipActions = Pick<ReturnType<typeof usePortalTooltip>,
  'showOnMouseEnter' | 'hideOnMouseLeave' | 'showOnFocus' | 'hideOnBlur' | 'dismiss'>;

export function SessionClientIcon({ client, fallbackLabel, size = 20, tooltipActions }: {
  client: UsageSession['client'];
  fallbackLabel: string;
  size?: number;
  tooltipActions: SessionTooltipActions;
}) {
  const label = client?.name || fallbackLabel;
  const brand = client && Object.hasOwn(clientBrands, client.id) ? clientBrands[client.id] : undefined;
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
      {brand ? <ProviderBrandIcon providerType={brand} size={size} /> : <IconGitBranch size={size} />}
    </span>
  );
}
