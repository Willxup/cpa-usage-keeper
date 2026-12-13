import { ProviderBrandIcon, type ProviderBrandIconKey } from '@/components/ProviderBrandIcon';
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

export function SessionClientIcon({ client, fallbackLabel, size = 20 }: {
  client: UsageSession['client'];
  fallbackLabel: string;
  size?: number;
}) {
  const label = client?.name || fallbackLabel;
  const brand = client && Object.hasOwn(clientBrands, client.id) ? clientBrands[client.id] : undefined;
  return brand ? <ProviderBrandIcon providerType={brand} size={size} ariaLabel={label} /> : (
    <span className={brandStyles.providerBrandIcon} role="img" aria-label={label} style={{ width: size, height: size }}>
      <IconGitBranch size={size} />
    </span>
  );
}
