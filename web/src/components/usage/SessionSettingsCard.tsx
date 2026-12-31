import { useCallback, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/Card';
import { Button } from '@/components/ui/Button';
import { notify } from '@/stores';
import { ConfirmModal } from '@/components/ui/ConfirmModal';
import { LoadState } from '@/components/ui/LoadState';
import { InlineAliasEditor } from './InlineAliasEditor';
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment';
import type { AuthManagedSessionItem } from '@/lib/types';
import styles from './SessionSettingsCard.module.scss';

export interface SessionSettingsCardProps {
  sessions: AuthManagedSessionItem[];
  loading?: boolean;
  failed?: boolean;

  revokingId?: string | null;
  aliasSavingId?: string | null;
  onLogout: (session: AuthManagedSessionItem) => void | Promise<void>;
  onSaveAlias?: (id: string, alias: string) => Promise<void>;
}

export function getSessionLogoutConfirmationKeys(session: AuthManagedSessionItem) {
  if (session.kind === 'admin') {
    return {
      titleKey: 'usage_stats.session_settings_admin_logout_title',
      bodyKey: 'usage_stats.session_settings_admin_logout_body',
      confirmKey: 'usage_stats.session_settings_logout_confirm',
    };
  }
  return {
    titleKey: 'usage_stats.session_settings_api_key_logout_title',
    bodyKey: 'usage_stats.session_settings_api_key_logout_body',
    confirmKey: 'usage_stats.session_settings_logout_confirm',
  };
}

function getSessionDisplayName(session: AuthManagedSessionItem, t: (key: string) => string) {
  if (session.kind === 'admin') {
    return session.alias || t('usage_stats.session_settings_admin_label');
  }
  return session.label || session.displayKey || t('usage_stats.session_settings_unknown_api_key');
}

function getSessionClientLabel(session: AuthManagedSessionItem, t: (key: string) => string) {
  return session.userAgent || t('usage_stats.session_settings_unknown_value');
}

export function SessionSettingsCard({ sessions, loading = false, failed = false, revokingId = null, aliasSavingId = null, onLogout, onSaveAlias }: SessionSettingsCardProps) {
  const { t } = useTranslation();
  const [confirmingSession, setConfirmingSession] = useState<AuthManagedSessionItem | null>(null);
  const sessionSettingsBodyRef = useRef<HTMLDivElement | null>(null);
  useScrollBoundaryContainment(sessionSettingsBodyRef);
  const confirmationKeys = confirmingSession ? getSessionLogoutConfirmationKeys(confirmingSession) : null;
  const confirmingLabel = confirmingSession ? getSessionDisplayName(confirmingSession, t) : '';
  const confirmingRevoking = confirmingSession ? revokingId === confirmingSession.id : false;

  const handleConfirmLogout = useCallback(async () => {
    if (!confirmingSession) {
      return;
    }
    try {
      await onLogout(confirmingSession);
      setConfirmingSession(null);
    } catch {
      notify.error(t('usage_stats.session_settings_logout_failed'), { key: 'session-logout' });
    }
  }, [confirmingSession, onLogout, t]);

  return (
    <Card
      title={t('usage_stats.session_settings_title')}
      className={`${styles.detailsFixedCard} ${styles.sessionSettingsCard}`}
    >
      <div ref={sessionSettingsBodyRef} className={styles.sessionSettingsBody}>
        {sessions.length === 0 && (failed || loading) ? (
          <LoadState failure={failed && t('usage_stats.session_settings_load_failed')} />
        ) : sessions.length === 0 ? (
          <div className={styles.hint}>{t('usage_stats.session_settings_empty')}</div>
        ) : (
          <div className={styles.sessionSettingsList}>
            {sessions.map((session) => {
              const isAdmin = session.kind === 'admin';
              const displayName = getSessionDisplayName(session, t);
              const clientLabel = getSessionClientLabel(session, t);
              const sourceLabel = session.source === 'embed'
                ? t('usage_stats.session_settings_source_embed')
                : session.source === 'oidc' ? t('usage_stats.session_settings_source_oidc') : t('usage_stats.session_settings_source_standard');
              const disabled = revokingId === session.id;
              const aliasSaving = aliasSavingId === session.id;
              const aliasDisabled = Boolean(aliasSavingId && !aliasSaving);
              // 详情项交给 CSS Grid 按可用宽度铺开，额外的最近 IP 不占用固定列。
              const details = [
                {
                  key: 'login-ip',
                  label: t('usage_stats.session_settings_login_ip'),
                  value: session.loginIp || t('usage_stats.session_settings_unknown_value'),
                },
                ...(session.lastSeenIp && session.lastSeenIp !== session.loginIp
                  ? [{ key: 'last-seen-ip', label: t('usage_stats.session_settings_last_seen_ip'), value: session.lastSeenIp }]
                  : []),
                {
                  key: 'last-seen-at',
                  label: t('usage_stats.session_settings_last_seen_at'),
                  value: session.lastSeenAt ?? session.loginAt ?? '-',
                },
                {
                  key: 'login-at',
                  label: t('usage_stats.session_settings_login_at'),
                  value: session.loginAt ?? '-',
                },
                {
                  key: 'expires-at',
                  label: t('usage_stats.session_settings_expires_at'),
                  value: session.expiresAt ?? '-',
                },
              ];
              return (
                <div key={session.id} className={styles.sessionSettingsItem}>
                  <div className={styles.sessionSettingsSummary}>
                    <div className={styles.sessionSettingsBadges}>
                      <span className={styles.sessionSettingsType}>
                        {isAdmin ? t('usage_stats.session_settings_type_admin') : t('usage_stats.session_settings_type_api_key')}
                      </span>
                      <span
                        className={`${styles.sessionSettingsSource} ${session.source === 'embed' ? styles.sessionSettingsSourceEmbed : styles.sessionSettingsSourceStandard}`}
                        data-session-source={session.source ?? 'standard'}
                      >
                        {sourceLabel}
                      </span>
                    </div>
                    <div className={styles.sessionSettingsNameRow}>
                      {isAdmin && onSaveAlias ? (
                        <InlineAliasEditor kind="session" alias={session.alias ?? ''} saving={aliasSaving}
                          disabled={aliasDisabled || !session.id.trim()} onSave={alias => onSaveAlias(session.id, alias)}>
                          <span className={styles.sessionSettingsName} title={displayName}>{displayName}</span>
                        </InlineAliasEditor>
                      ) : (
                        <span className={styles.sessionSettingsName} title={displayName}>{displayName}</span>
                      )}
                    </div>
                  </div>
                  <div className={styles.sessionSettingsClient}>
                    <span className={styles.sessionSettingsClientLabel}>{t('usage_stats.session_settings_user_agent')}</span>
                    <span className={styles.sessionSettingsClientValue}>{clientLabel}</span>
                  </div>
                  <dl className={styles.sessionSettingsDetails}>
                    {details.map((detail) => (
                      <div key={detail.key} className={styles.sessionSettingsDetailItem}>
                        <dt className={styles.sessionSettingsDetailLabel}>{detail.label}</dt>
                        <dd className={styles.sessionSettingsDetailValue}>{detail.value}</dd>
                      </div>
                    ))}
                  </dl>
                  <div className={styles.sessionSettingsActions}>
                    {session.current ? (
                      <span className={styles.sessionSettingsCurrent} data-session-current="true">
                        <span
                          className={styles.sessionSettingsCurrentDot}
                          data-session-current-dot="true"
                          aria-hidden="true"
                        />
                        <span>{t('usage_stats.session_settings_current')}</span>
                      </span>
                    ) : (
                      <Button
                        type="button"
                        variant="danger"
                        size="sm"
                        appearance="action"
                        className={styles.sessionSettingsLogoutButton}
                        onClick={() => setConfirmingSession(session)}
                        disabled={disabled}
                        aria-label={t('usage_stats.session_settings_logout_one')}
                      >
                        {disabled ? t('usage_stats.session_settings_logging_out') : t('common.logout')}
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      <ConfirmModal
        open={Boolean(confirmingSession && confirmationKeys)}
        title={confirmationKeys ? t(confirmationKeys.titleKey) : ''}
        description={confirmationKeys ? t(confirmationKeys.bodyKey, { label: confirmingLabel }) : undefined}
        cancelText={t('common.cancel')}
        confirmText={confirmingRevoking
          ? t('usage_stats.session_settings_logging_out')
          : confirmationKeys
            ? t(confirmationKeys.confirmKey)
            : t('common.confirm')}
        confirmVariant="danger"
        loading={confirmingRevoking}
        onClose={() => setConfirmingSession(null)}
        onConfirm={handleConfirmLogout}
      />
    </Card>
  );
}
