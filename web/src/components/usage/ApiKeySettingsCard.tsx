import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { IconButton } from '@/components/ui/IconButton';
import { Input } from '@/components/ui/Input';
import { LoadState } from '@/components/ui/LoadState';
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip';
import { IconCheck, IconCopy, IconEye, IconEyeOff, IconShield } from '@/components/ui/icons';
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon';
import { resolveCredentialBrand } from '@/lib/brands';
import { CredentialAccessModal } from './CredentialAccessModal';
import { PillSwitcher } from '@/components/ui/PillSwitcher';
import { InlineAliasEditor } from './InlineAliasEditor';
import { formatCredentialTimestamp } from './credentials/credentialViewModels';
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment';
import type { CpaApiKeySettingsItem } from '@/lib/types';
import { notify } from '@/stores';
import styles from './ApiKeySettingsCard.module.scss';

type ClipboardWriter = Pick<Clipboard, 'writeText'>;
type CopyTextArea = {
  value: string;
  readOnly: boolean;
  style: {
    position?: string;
    opacity?: string;
    pointerEvents?: string;
    top?: string;
    left?: string;
  };
  setAttribute: (name: string, value: string) => void;
  focus: () => void;
  select: () => void;
  remove?: () => void;
};
type CopyDocument = {
  activeElement?: { isConnected: boolean; focus: (options?: FocusOptions) => void } | null;
  body?: {
    appendChild: (node: CopyTextArea) => unknown;
    removeChild?: (node: CopyTextArea) => unknown;
  };
  createElement?: (tagName: 'textarea') => CopyTextArea;
  execCommand?: (command: string) => boolean;
};
type CopyContext = {
  clipboard?: ClipboardWriter;
  document?: CopyDocument;
};

export async function copyApiKeyToClipboard(apiKey: string | undefined, context: CopyContext = {}) {
  if (!apiKey) {
    return;
  }
  const clipboard = context.clipboard ?? globalThis.navigator?.clipboard;
  if (clipboard) {
    try {
      await clipboard.writeText(apiKey);
      return;
    } catch {
      // HTTP LAN pages can block navigator.clipboard; fall back to a selected textarea copy.
    }
  }
  const documentRef = context.document ?? (typeof document !== 'undefined' ? document as unknown as CopyDocument : undefined);
  const textarea = documentRef?.createElement?.('textarea');
  if (!documentRef?.body || !documentRef.execCommand || !textarea) {
    throw new Error('clipboard is not available');
  }
  textarea.value = apiKey;
  textarea.readOnly = true;
  textarea.setAttribute('aria-hidden', 'true');
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  textarea.style.pointerEvents = 'none';
  textarea.style.top = '0';
  textarea.style.left = '0';
  const previouslyFocused = documentRef.activeElement;
  documentRef.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  try {
    if (!documentRef.execCommand('copy')) {
      throw new Error('copy command failed');
    }
  } finally {
    if (textarea.remove) {
      textarea.remove();
    } else {
      documentRef.body.removeChild?.(textarea);
    }
    // 兼容复制借用焦点后还给原控件，避免一次复制打断页面的键盘操作。
    if (previouslyFocused?.isConnected) previouslyFocused.focus({ preventScroll: true });
  }
}

export interface ApiKeySettingsCardProps {
  onAccessSaved?: () => void;
  onAuthRequired?: () => void;
  apiKeys: CpaApiKeySettingsItem[];
  hideApiKeyPlaintext?: boolean;
  loading?: boolean;
  failed?: boolean;

  savingId?: string | null;
  onSaveAlias: (id: string, keyAlias: string) => void | Promise<void>;
}

function ApiKeyRow({ item, hideApiKeyPlaintext, savingId, copied, onCopy, onSaveAlias, renderSourceText, onAccess }: {
  onAccess: () => void;
  item: CpaApiKeySettingsItem;
  hideApiKeyPlaintext: boolean;
  savingId: string | null;
  copied: boolean;
  onCopy: (id: string, apiKey: string) => Promise<void>;
  onSaveAlias: ApiKeySettingsCardProps['onSaveAlias'];
  renderSourceText: (value: string) => ReactNode;
}) {
  const { t } = useTranslation();
  const [revealed, setRevealed] = useState(false);
  const plugin = item.sourceType === 'plugin';
  const identityName = plugin ? t('usage_stats.api_key_settings_plugin_identity', { id: item.id }) : item.displayKey;
  const name = item.keyAlias || identityName;
  const plaintextKey = plugin || hideApiKeyPlaintext ? undefined : item.apiKey;
  const revealedKey = revealed ? plaintextKey : undefined;
  const copyLabel = t(copied ? 'usage_stats.api_key_settings_copied' : 'usage_stats.api_key_settings_copy');
  const toggleLabel = t(revealedKey ? 'usage_stats.api_key_settings_hide_key' : 'usage_stats.api_key_settings_show_key');
  return (
    <li className={styles.apiKeySettingsItem}>
      <div className={styles.identity}>
        <div className={styles.name}>
          <InlineAliasEditor kind="apiKey" alias={item.keyAlias} saving={savingId === item.id}
            disabled={Boolean(savingId && savingId !== item.id)} onSave={alias => onSaveAlias(item.id, alias)}>
            <span className={styles.apiKeySettingsText} tabIndex={0}>{name}</span>
          </InlineAliasEditor>
          <span className={plugin ? styles.plugin : styles.native}>{t(plugin ? 'usage_stats.api_key_settings_plugin' : 'usage_stats.api_key_settings_native')}</span>
        </div>
        <div className={styles.key}>
          {plugin ? <span className={styles.apiKeySettingsText} tabIndex={0}>{identityName}</span> :
            <span className={revealedKey ? styles.revealed : styles.apiKeySettingsText} tabIndex={0}>{revealedKey || item.displayKey}</span>}
          {plaintextKey && <div className={styles.apiKeySettingsKeyActions}>
          <IconButton size="xs" variant="ghost" ariaLabel={toggleLabel} aria-pressed={Boolean(revealedKey)}
            onClick={() => setRevealed((current) => !current)}>
            {revealedKey ? <IconEye size={14} /> : <IconEyeOff size={14} />}
          </IconButton>
          <IconButton size="xs" variant="ghost"
            className={copied ? styles.apiKeySettingsCopyIconButtonCopied : undefined}
            onClick={() => void onCopy(item.id, plaintextKey)} ariaLabel={copyLabel}>
            {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
          </IconButton>
          </div>}
        </div>
        {plugin && <div className={styles.source}>{t('usage_stats.api_key_settings_source')} · {renderSourceText(item.accessProvider.replace(/^plugin:/, ''))}</div>}
      </div>
      <div className={styles.grants}>
        {plugin ? '—' : item.credentialCount ? <>
          <div className={styles.summary}>
            {item.credentialTypes?.slice(0, 3).map(type => <ProviderBrandIcon key={type} brand={resolveCredentialBrand(type)} size={22} />)}
            <strong>{t('usage_stats.key_access_count', { count: item.credentialCount })}</strong>
          </div>
          <span className={styles.permissions}>
            {item.canViewDetail || item.canRefreshQuota
              ? [item.canViewDetail && t('usage_stats.key_access_detail'), item.canRefreshQuota && t('usage_stats.key_access_refresh')].filter(Boolean).join(' · ')
              : t('usage_stats.key_access_list_only')}
          </span>
        </> : t('usage_stats.key_access_none')}
      </div>
      <div className={styles.sync}>
        {!plugin && item.lastSyncedAt ? <time dateTime={item.lastSyncedAt}>{(formatCredentialTimestamp(item.lastSyncedAt) ?? item.lastSyncedAt).replace(/ UTC(?:[+-]\d{2}:\d{2})?$/, '')}</time> : '—'}
      </div>
      {!plugin && <Button className={styles.access} variant="secondary" aria-haspopup="dialog" onClick={onAccess}>
        <IconShield size={15} />{t('usage_stats.key_access')}
      </Button>}
    </li>
  );
}

export function ApiKeySettingsCard({ apiKeys, hideApiKeyPlaintext = false, loading = false, failed = false, savingId = null, onSaveAlias, onAccessSaved, onAuthRequired }: ApiKeySettingsCardProps) {
  const [target, setTarget] = useState<CpaApiKeySettingsItem | null>(null);
  const { t } = useTranslation();
  const [source, setSource] = useState<'all' | 'native' | 'plugin'>('all');
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();
  // 搜索只匹配公开展示值，避免通过命中结果推测未显示的 Key 明文。
  const visible = apiKeys.filter(item => (source === 'all' || source === item.sourceType) &&
    [item.keyAlias, item.displayKey, item.accessProvider].some(value => value.toLowerCase().includes(query)));
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const copyResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const apiKeySettingsBodyRef = useRef<HTMLDivElement | null>(null);
  const tooltipId = useId();
  const tooltip = usePortalTooltip();
  useScrollBoundaryContainment(apiKeySettingsBodyRef);
  useEffect(() => () => {
    if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
  }, []);
  const handleCopyApiKey = useCallback(async (id: string, apiKey: string) => {
    try {
      await copyApiKeyToClipboard(apiKey);
      setCopiedId(id);
      if (copyResetTimerRef.current) clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = setTimeout(() => setCopiedId(null), 1600);
    } catch {
      setCopiedId(null);
      notify.error(t('usage_stats.api_key_settings_copy_failed'));
    }
  }, [t]);
  const showLoadState = apiKeys.length === 0 && (failed || loading);
  const renderSourceText = (value: string) => (
    <span className={styles.apiKeySettingsText} tabIndex={0}
      aria-describedby={tooltip.tooltip?.lines[0] === value ? tooltipId : undefined}
      onMouseEnter={(event) => tooltip.showOnMouseEnter([value], event.currentTarget)}
      onMouseLeave={(event) => tooltip.hideOnMouseLeave(event.currentTarget)}
      onFocus={(event) => tooltip.showOnFocus([value], event.currentTarget)}
      onBlur={(event) => tooltip.hideOnBlur(event.currentTarget)}>
      {value}
    </span>
  );
  return (
    <Card title={t('usage_stats.api_key_settings_title')} titleMeta={!showLoadState && <span className={styles.count}>{apiKeys.length}</span>}
      variant="flush" className={styles.panel} extra={<div className={styles.filters}>
        <PillSwitcher variant="compact" ariaLabel={t('usage_stats.api_key_settings_source')} value={source} onChange={setSource}
          options={(['all', 'native', 'plugin'] as const).map(value => ({value, label: t(value === 'all' ? 'usage_stats.filter_all' : `usage_stats.api_key_settings_${value}`)}))} />
        <Input type="search" variant="subtle" aria-label={t('usage_stats.api_key_settings_search')} placeholder={t('usage_stats.api_key_settings_search')}
          value={search} onChange={event => setSearch(event.target.value)} />
      </div>}>
      <div ref={apiKeySettingsBodyRef} className={styles.apiKeySettingsBody}>
        {showLoadState ? (
          <LoadState failure={failed && t('usage_stats.api_key_settings_load_failed')} />
        ) : apiKeys.length === 0 ? (
          <div className={styles.hint}>{t('usage_stats.api_key_settings_empty')}</div>
        ) : (
          <>
            <div className={styles.head}><span>{t('usage_stats.api_key_settings_name')}</span>
              <span>{t('usage_stats.key_access_visible')}</span>
              <span className={styles.sync}>{t('usage_stats.api_key_settings_last_synced')}</span>
              <span>{t('usage_stats.key_access_actions')}</span>
            </div>
            {!visible.length && <div className={styles.hint}>{t('usage_stats.api_key_settings_no_results')}</div>}
            <ul>
            {visible.map((item) => <ApiKeyRow key={item.id} item={item} onAccess={() => setTarget(item)} hideApiKeyPlaintext={hideApiKeyPlaintext}
              savingId={savingId} copied={copiedId === item.id} onCopy={handleCopyApiKey} onSaveAlias={onSaveAlias} renderSourceText={renderSourceText} />)}
            </ul>
          </>
        )}
      </div>
      <PortalTooltip tooltip={tooltip.tooltip} id={tooltipId} />
      {target && <CredentialAccessModal key={target.id} id={target.id} name={target.keyAlias || target.displayKey}
        onAuthRequired={onAuthRequired} onClose={() => setTarget(null)} onSaved={() => {
          onAccessSaved?.();
          notify.success(t('usage_stats.key_access_saved'), { key: 'key-access' });
        }} />}
    </Card>
  );
}
