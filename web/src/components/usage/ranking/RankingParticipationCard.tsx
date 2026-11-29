import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { MainActionButton } from '@/components/ui/MainActionButton';
import { MetricChip } from '@/components/ui/MetricChip';
import { Modal } from '@/components/ui/Modal';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { ApiError, appPath } from '@/lib/api';
import { formatRankingUTC } from './formatRankingMetrics';
import { RankingAvatar } from './RankingAvatar';
import { cancelRegistration, startRegistration, syncRanking, withdrawRanking, type RankingStatus } from './rankingApi';
import { type useRankingResource, type CatalogResource } from './useRankingResource';
import { useRegistrationPolling } from './useRegistrationPolling';
import styles from './RankingSection.module.scss';

interface Props {
  status: ReturnType<typeof useRankingResource<RankingStatus>>;
  catalog: CatalogResource;
  refresh: (force?: boolean) => Promise<void>;
  onAuthRequired?: () => void;
}

export function RankingParticipationCard({ status, catalog, refresh, onAuthRequired }: Props) {
  const { t } = useTranslation();
  const [modal, setModal] = useState<'join' | 'withdraw' | null>(null);
  const [choice, setChoice] = useState<string>();
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState(false);
  const seat = status.data;
  const bound = seat?.status === 'active' || seat?.status === 'disabled';
  const pending = seat?.status === 'pending_oauth';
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
    setChoice(undefined); setFailed(false); setModal('join');
    void catalog.refresh();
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
      setModal(null);
      if (!/^https?:\/\//i.test(authorize_url)) throw new Error('Invalid authorization URL');
      popup.location.replace(authorize_url);
    } catch (err) {
      popup.close();
      throw err;
    } finally { await status.refresh(); }
  };
  const lastSync = [seat?.today_synced_at, seat?.yesterday_synced_at].filter((v): v is string => Boolean(v)).sort((a, b) => Date.parse(b) - Date.parse(a))[0];
  const errorBox = <div className={styles.errorBox} role="alert">{t('ranking.action_failed')}</div>;
  return <>
    <Card className={styles.card} title={t('ranking.participation_title')} titleMeta={<div className={styles.meta}>
      <QuestionMarkHelp label={t('ranking.participation_help_label')} description={t('ranking.participation_help')}><span>{t('ranking.participation_help')}</span></QuestionMarkHelp>
      {seat && <span className={styles.badge}>{t(`ranking.${seat.status === 'withdrawn' ? 'unregistered' : seat.status}`)}</span>}
    </div>} extra={<div className={styles.controls}>
      {!seat && status.loading && <LoadingSpinner size={14} />}
      {(seat?.status === 'unregistered' || seat?.status === 'withdrawn') && <MainActionButton onClick={openJoin}>{t('ranking.join_action')}</MainActionButton>}
      {pending && <><div className={styles.pending}><LoadingSpinner size={14} />{t('ranking.waiting')}</div>
        <Button variant="secondary" size="sm" loading={busy === 'open'} onClick={() => void run('open', () => authorize())}>{t('ranking.reopen')}</Button>
        <Button variant="ghost" size="sm" loading={busy === 'cancel'} onClick={() => void run('cancel', async () => { await cancelRegistration(); await status.refresh(); })}>{t('common.cancel')}</Button></>}
      {bound && <><Button variant="secondary" size="sm" loading={busy === 'sync'} onClick={() => void run('sync', async () => { await syncRanking(); await status.refresh(); })}>{t('ranking.sync_now')}</Button>
        <Button variant="danger" appearance="ghost" size="sm" onClick={() => { setFailed(false); setModal('withdraw'); }}>{t('ranking.leave')}</Button></>}
    </div>}>
      {status.error && <div role="alert" className={styles.errorBox}>{t('ranking.load_failed')}<Button size="sm" variant="secondary" onClick={() => void status.refresh()}>{t('common.retry')}</Button></div>}
      {failed && !modal && errorBox}
      {bound && <div className={styles.seat}><div className={styles.identity}><RankingAvatar size={32} path={catalog.pathFor(seat.avatar_id)} /><strong>{seat.display_name}</strong></div>
        <div className={styles.controls}><MetricChip variant="meta" label="ID" value={`#${seat.client_id}`} /><MetricChip variant="meta" label={t('ranking.last_sync')} value={formatRankingUTC(lastSync)} /></div></div>}
    </Card>
    <Modal open={modal === 'join'} title={t('ranking.join_modal_title')} width={480} onClose={() => setModal(null)} closeDisabled={Boolean(busy)} footer={<>
      <Button variant="secondary" disabled={Boolean(busy)} onClick={() => setModal(null)}>{t('common.cancel')}</Button>
      <Button variant="primary" loading={busy === 'join'} disabled={!avatarId || catalog.loading || Boolean(catalog.error)} onClick={() => void run('join', () => authorize(avatarId))}>{t('ranking.authorize')}</Button>
    </>}>
      {failed && errorBox}
      {catalog.loading ? <div className={styles.busy}><LoadingSpinner size={24} /></div> : catalog.error ? <div className={styles.errorBox} role="alert">{t('ranking.load_failed')}<Button size="sm" onClick={() => void catalog.refresh()}>{t('common.retry')}</Button></div>
        : <div className={styles.grid}>{catalog.data?.avatars.map(item => <button type="button" key={item.avatar_id} className={styles.choice} aria-pressed={avatarId === String(item.avatar_id)} aria-label={t('ranking.avatar', { id: item.avatar_id })} onClick={() => setChoice(String(item.avatar_id))}>
          <RankingAvatar path={item.path} size={44} /></button>)}</div>}
    </Modal>
    <Modal open={modal === 'withdraw'} width={420} title={t('ranking.withdraw_modal_title')} closeDisabled={Boolean(busy)} onClose={() => setModal(null)} footer={<>
      <Button variant="secondary" disabled={Boolean(busy)} onClick={() => setModal(null)}>{t('common.cancel')}</Button>
      <Button variant="danger" loading={busy === 'withdraw'} onClick={() => void run('withdraw', async () => { await withdrawRanking(); setModal(null); await refresh(true); })}>{t('ranking.confirm_withdraw')}</Button>
    </>}>
      {t('ranking.withdraw_body')}{failed && errorBox}
    </Modal>
  </>;
}
