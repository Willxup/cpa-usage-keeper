import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { MainActionButton } from '@/components/ui/MainActionButton';
import { Modal } from '@/components/ui/Modal';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { ApiError, appPath } from '@/lib/api';
import { formatRankingUTC } from './formatRankingMetrics';
import { RankingAvatar } from './RankingAvatar';
import { cancelRegistration, startRegistration, syncRanking, withdrawRanking, type RankingStatus } from './rankingApi';
import { type useRankingResource, type CatalogResource } from './useRankingResource';
import { useRegistrationPolling } from './useRegistrationPolling';
import styles from './RankingControls.module.scss';

interface Props {
  status: ReturnType<typeof useRankingResource<RankingStatus>>;
  catalog: CatalogResource;
  refresh: (force?: boolean) => Promise<void>;
  onAuthRequired?: () => void;
}

export function RankingParticipationCard({ status, catalog, refresh, onAuthRequired }: Props) {
  const { t } = useTranslation();
  const [step, setStep] = useState<'modal' | 'join_confirm' | 'withdraw' | null>(null);
  const [choice, setChoice] = useState<string>();
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState(false);
  const seat = status.data;
  const bound = seat?.status === 'active' || seat?.status === 'disabled';
  const pending = seat?.status === 'pending_oauth';
  const [wasPending, setWasPending] = useState(Boolean(pending));

  // 挂起授权完成变为已参榜时自动收起弹窗，直接展示榜单本实例高亮。
  if (Boolean(pending) !== wasPending) {
    setWasPending(Boolean(pending));
    if (wasPending && bound) {
      setStep(null);
      setFailed(false);
    }
  }

  const handleError = useCallback((err: unknown) => {
    if (err instanceof ApiError && err.status === 401) onAuthRequired?.();
    else setFailed(true);
  }, [onAuthRequired]);

  const reconcile = useCallback(async (force = false) => {
    if (force) setFailed(false);
    await refresh(force);
  }, [refresh]);

  useRegistrationPolling(pending, reconcile, handleError);

  const run = async (name: string, action: () => Promise<unknown>) => {
    setFailed(false);
    setBusy(name);
    try { await action(); } catch (err) { handleError(err); } finally { setBusy(''); }
  };

  const defaultId = catalog.data?.default_avatar_id;
  const avatarId = choice ?? (defaultId == null ? undefined : String(defaultId));

  const openJoin = () => {
    setChoice(undefined);
    setFailed(false);
    setStep('modal');
    void catalog.refresh();
  };

  const openManage = () => {
    setFailed(false);
    setStep('modal');
  };

  const closeModal = () => {
    if (busy) return;
    setFailed(false);
    setStep(null);
  };

  const authorize = async (selectedAvatar?: string) => {
    const url = new URL(appPath('/ranking'), window.location.origin);
    url.searchParams.set('ranking_oauth', '1');
    // 点击时先打开空窗，等新的一次性授权链接返回后再导航。
    const popup = window.open('about:blank', '_blank');
    if (!popup) throw new Error('Authorization popup blocked');
    popup.opener = null;
    try {
      const { authorize_url } = await startRegistration(selectedAvatar, url.href);
      if (!/^https?:\/\//i.test(authorize_url)) throw new Error('Invalid authorization URL');
      popup.location.replace(authorize_url);
    } catch (err) {
      popup.close();
      throw err;
    } finally {
      await status.refresh();
    }
  };

  const lastSync = [seat?.today_synced_at, seat?.yesterday_synced_at]
    .filter((v): v is string => Boolean(v))
    .sort((a, b) => Date.parse(b) - Date.parse(a))[0];

  const errorBox = <div className={styles.modalErrorBox} role="alert">{t('ranking.action_failed')}</div>;

  const helpNode = (
    <QuestionMarkHelp label={t('ranking.participation_help_label')} description={t('ranking.participation_help')}>
      <span>{t('ranking.participation_help')}</span>
    </QuestionMarkHelp>
  );

  const modalTitle = step === 'withdraw'
    ? t('ranking.withdraw_modal_title')
    : step === 'join_confirm'
      ? t('ranking.join_confirm_title')
      : (
        <span className={styles.modalTitleTrack}>
          <span>{bound || pending ? t('ranking.participation_title') : t('ranking.join_modal_title')}</span>
          {helpNode}
          {seat && (bound || pending) && (
            <span className={`${styles.badge} ${seat.status === 'active' ? styles.badgeActive : seat.status === 'disabled' ? styles.badgeRestricted : ''}`.trim()}>
              {t(`ranking.${seat.status}`)}
            </span>
          )}
        </span>
      );

  const modalFooter = step === 'withdraw' ? (
    <>
      <Button variant="secondary" appearance="action" disabled={Boolean(busy)} onClick={() => { setFailed(false); setStep('modal'); }}>
        {t('common.cancel')}
      </Button>
      <Button variant="danger" appearance="action" loading={busy === 'withdraw'} onClick={() => void run('withdraw', async () => { await withdrawRanking(); setStep(null); await refresh(true); })}>
        {t('ranking.confirm_withdraw')}
      </Button>
    </>
  ) : step === 'join_confirm' ? (
    <>
      <Button variant="secondary" appearance="action" disabled={Boolean(busy)} onClick={() => { setFailed(false); setStep('modal'); }}>
        {t('ranking.back')}
      </Button>
      <Button
        variant="primary"
        appearance="action"
        loading={busy === 'join'}
        disabled={!avatarId}
        onClick={() => void run('join', async () => {
          await authorize(avatarId);
          setStep('modal');
        })}
      >
        {t('ranking.confirm_authorize')}
      </Button>
    </>
  ) : bound && seat ? (
    <div className={styles.profileFooter}>
      <Button variant="danger" appearance="action" disabled={Boolean(busy)} onClick={() => { setFailed(false); setStep('withdraw'); }}>
        {t('ranking.leave')}
      </Button>
      <div className={styles.profileFooterRight}>
        <Button variant="secondary" appearance="action" loading={busy === 'sync'} disabled={Boolean(busy) && busy !== 'sync'} onClick={() => void run('sync', async () => { await syncRanking(); await refresh(true); })}>
          {t('ranking.sync_now')}
        </Button>
        <Button variant="secondary" appearance="action" disabled={Boolean(busy)} onClick={closeModal}>
          {t('common.close')}
        </Button>
      </div>
    </div>
  ) : pending ? (
    <>
      <Button variant="secondary" appearance="action" loading={busy === 'cancel'} disabled={Boolean(busy) && busy !== 'cancel'} onClick={() => void run('cancel', async () => { await cancelRegistration(); setStep(null); await status.refresh(); })}>
        {t('common.cancel')}
      </Button>
      <Button variant="primary" appearance="action" loading={busy === 'open'} disabled={Boolean(busy) && busy !== 'open'} onClick={() => void run('open', () => authorize())}>
        {t('ranking.reopen')}
      </Button>
    </>
  ) : (
    <>
      <Button variant="secondary" appearance="action" disabled={Boolean(busy)} onClick={closeModal}>
        {t('common.cancel')}
      </Button>
      <Button
        variant="primary"
        appearance="action"
        disabled={!avatarId || catalog.loading || Boolean(catalog.error)}
        onClick={() => {
          setFailed(false);
          setStep('join_confirm');
        }}
      >
        {t('ranking.authorize')}
      </Button>
    </>
  );

  return (
    <>
      <div className={styles.participationTriggerWrap}>
        {!seat && status.loading ? (
          <MainActionButton shellClassName={styles.profileShell} disabled>
            <LoadingSpinner size={13} />
            <span>{t('ranking.join_action')}</span>
          </MainActionButton>
        ) : status.error && !seat ? (
          <Button size="sm" variant="secondary" appearance="action" onClick={() => void status.refresh()}>
            {t('common.retry')}
          </Button>
        ) : bound && seat ? (
          <MainActionButton
            shellClassName={`${styles.profileShell} ${styles.profileShellBound}`.trim()}
            aria-label={`${seat.display_name} · ${t('ranking.participation_title')}`}
            onClick={openManage}
          >
            <RankingAvatar size={20} path={catalog.pathFor(seat.avatar_id)} />
            <span className={styles.profileTriggerName}>{seat.display_name}</span>
            {seat.status === 'disabled' && <span className={styles.restrictedDot} aria-hidden="true" />}
          </MainActionButton>
        ) : pending ? (
          <MainActionButton shellClassName={styles.profileShell} onClick={openManage}>
            <LoadingSpinner size={13} />
            <span>{t('ranking.pending_oauth')}</span>
          </MainActionButton>
        ) : (
          <MainActionButton shellClassName={styles.profileShell} onClick={openJoin}>
            {t('ranking.join_action')}
          </MainActionButton>
        )}
      </div>

      <Modal
        open={step !== null}
        title={modalTitle}
        width={step === 'withdraw' ? 420 : step === 'join_confirm' || bound || pending ? 460 : 520}
        onClose={closeModal}
        closeDisabled={Boolean(busy)}
        footer={modalFooter}
      >
        {step === 'withdraw' ? (
          <div className={styles.modalStack}>
            <p className={styles.confirmText}>{t('ranking.withdraw_body')}</p>
            {failed && errorBox}
          </div>
        ) : step === 'join_confirm' ? (
          <div className={styles.modalStack}>
            <p className={styles.confirmText}>{t('ranking.join_confirm_intro')}</p>
            <ul className={styles.joinRulesList}>
              <li>{t('ranking.join_rule_no_fake')}</li>
              <li>{t('ranking.join_rule_no_ads')}</li>
            </ul>
            <div className={styles.joinBanNotice}>{t('ranking.join_rule_ban_notice')}</div>
            {failed && errorBox}
          </div>
        ) : bound && seat ? (
          <div className={styles.modalStack}>
            {failed && errorBox}
            <div className={styles.profileIdentity}>
              <RankingAvatar size={52} path={catalog.pathFor(seat.avatar_id)} />
              <div className={styles.profileIdentityText}>
                <strong>{seat.display_name}</strong>
                <span>#{seat.client_id}</span>
              </div>
            </div>
            <dl className={styles.syncFacts}>
              <div>
                <dt>ID</dt>
                <dd>#{seat.client_id}</dd>
              </div>
              <div>
                <dt>{t('ranking.last_sync')}</dt>
                <dd>{formatRankingUTC(lastSync)}</dd>
              </div>
            </dl>
          </div>
        ) : pending ? (
          <div className={styles.modalStack}>
            {failed && errorBox}
            <div className={styles.pendingCard}>
              <LoadingSpinner size={18} />
              <span>{t('ranking.waiting')}</span>
            </div>
          </div>
        ) : (
          <div className={styles.modalStack}>
            {failed && errorBox}
            {catalog.loading ? (
              <div className={styles.busy}><LoadingSpinner size={24} /></div>
            ) : catalog.error ? (
              <div className={styles.modalErrorBox} role="alert">
                <span>{t('ranking.load_failed')}</span>
                <Button size="sm" variant="secondary" appearance="action" onClick={() => void catalog.refresh()}>{t('common.retry')}</Button>
              </div>
            ) : (
              <div className={styles.avatarGrid}>
                {catalog.data?.avatars.map((item) => (
                  <button
                    type="button"
                    key={item.avatar_id}
                    className={styles.choice}
                    aria-pressed={avatarId === String(item.avatar_id)}
                    aria-label={t('ranking.avatar', { id: item.avatar_id })}
                    onClick={() => setChoice(String(item.avatar_id))}
                  >
                    <RankingAvatar path={item.path} size={44} />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </Modal>
    </>
  );
}
