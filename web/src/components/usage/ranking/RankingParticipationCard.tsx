import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Badge } from '@/components/ui/Badge';
import { Button } from '@/components/ui/Button';
import { InlineNotice } from '@/components/ui/InlineNotice';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { MainActionButton } from '@/components/ui/MainActionButton';
import { Modal } from '@/components/ui/Modal';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { IconChevronDown, IconCircleAlert } from '@/components/ui/icons';
import { ApiError } from '@/lib/api';
import { formatRankingTime } from './formatRankingMetrics';
import { RankingAvatar } from './RankingAvatar';
import { cancelRegistration, startRegistration, syncRanking, withdrawRanking, type RankingStatus } from './rankingApi';
import { type useRankingResource, type CatalogResource } from './useRankingResource';
import { useRegistrationPolling } from './useRegistrationPolling';
import styles from './RankingControls.module.scss';

interface Props {
  status: ReturnType<typeof useRankingResource<RankingStatus>>;
  catalog: CatalogResource;
  refresh: (force?: boolean) => Promise<void>;
  timezone?: string;
  joinDisabled?: boolean;
  onAuthRequired?: () => void;
}

type ModalStep = 'modal' | 'withdraw';
type StepDirection = 'none' | 'forward' | 'backward';

export function RankingParticipationCard({ status, catalog, refresh, timezone, joinDisabled = false, onAuthRequired }: Props) {
  const { t } = useTranslation();
  const [step, setStep] = useState<ModalStep | null>(null);
  const [direction, setDirection] = useState<StepDirection>('none');
  const [choice, setChoice] = useState<string>();
  const [fallbackOpen, setFallbackOpen] = useState(false);
  const [busy, setBusy] = useState('');
  const [failed, setFailed] = useState(false);
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const innerRef = useRef<HTMLDivElement | null>(null);
  const prevHeightRef = useRef(0);
  const wasOpenRef = useRef(false);
  const avatarGridRef = useRef<HTMLDivElement | null>(null);
  const avatarScrollTopRef = useRef(0);

  const seat = status.data;
  const bound = seat?.status === 'active' || seat?.status === 'disabled';
  const pending = seat?.status === 'pending_oauth';
  const [wasPending, setWasPending] = useState(Boolean(pending));

  // 挂起授权完成变为已参榜时自动收起弹窗，直接展示榜单本实例高亮。
  if (Boolean(pending) !== wasPending) {
    setWasPending(Boolean(pending));
    if (wasPending && bound) {
      setDirection('none');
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

  // 重开或取消期间中止旧轮询，待新授权就绪后重新轮询。
  useRegistrationPolling(pending && !busy, reconcile, handleError);

  const run = async (name: string, action: () => Promise<unknown>) => {
    setFailed(false);
    setBusy(name);
    try { await action(); } catch (err) { handleError(err); } finally { setBusy(''); }
  };

  const viewKey = step === 'withdraw'
    ? 'withdraw'
    : bound
      ? 'bound'
      : pending
        ? 'pending'
        : 'join';

  // 切换前记录当前视口高度与头像列表滚动偏移，供提交后 FLIP 平滑过渡与返回还原使用。
  const transitionToStep = (nextStep: ModalStep, dir: StepDirection) => {
    if (avatarGridRef.current) {
      avatarScrollTopRef.current = avatarGridRef.current.scrollTop;
    }
    prevHeightRef.current = viewportRef.current?.offsetHeight ?? 0;
    setFailed(false);
    setDirection(dir);
    setStep(nextStep);
  };

  const toggleFallback = () => {
    if (avatarGridRef.current) {
      avatarScrollTopRef.current = avatarGridRef.current.scrollTop;
    }
    prevHeightRef.current = viewportRef.current?.offsetHeight ?? 0;
    const nextOpen = !fallbackOpen;
    setFallbackOpen(nextOpen);
    if (nextOpen && !catalog.data && !catalog.loading) {
      void catalog.refresh();
    }
  };

  const openJoin = () => {
    if (joinDisabled) return;
    avatarScrollTopRef.current = 0;
    prevHeightRef.current = 0;
    setDirection('none');
    setChoice(undefined);
    setFallbackOpen(false);
    setFailed(false);
    setStep('modal');
  };

  const openManage = () => {
    prevHeightRef.current = 0;
    setDirection('none');
    setFailed(false);
    setStep('modal');
  };

  const closeModal = () => {
    if (busy) return;
    prevHeightRef.current = 0;
    setDirection('none');
    setFailed(false);
    setStep(null);
  };

  // 步骤或折叠状态切换后同步还原头像网格 scrollTop，并以 FLIP 弹簧曲线平滑插值视口高度。
  useLayoutEffect(() => {
    if (step === null) return;
    if (viewKey === 'join' && fallbackOpen && avatarGridRef.current && avatarScrollTopRef.current > 0) {
      avatarGridRef.current.scrollTop = avatarScrollTopRef.current;
    }

    const viewport = viewportRef.current;
    const nextHeight = innerRef.current?.offsetHeight ?? 0;
    const prevHeight = prevHeightRef.current;
    prevHeightRef.current = 0;

    const prefersReducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    if (
      prefersReducedMotion
      || !viewport
      || prevHeight <= 0
      || nextHeight <= 0
      || Math.abs(prevHeight - nextHeight) <= 1
    ) {
      if (viewport) {
        viewport.style.height = '';
        viewport.style.transition = '';
      }
      return;
    }

    viewport.style.transition = 'none';
    viewport.style.height = `${prevHeight}px`;
    void viewport.offsetHeight;
    viewport.style.transition = 'height 0.32s cubic-bezier(0.22, 1, 0.36, 1)';
    viewport.style.height = `${nextHeight}px`;

    const clearHeight = () => {
      viewport.style.height = '';
      viewport.style.transition = '';
    };
    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === viewport && event.propertyName === 'height') {
        clearHeight();
      }
    };

    viewport.addEventListener('transitionend', onTransitionEnd);
    const fallbackTimer = window.setTimeout(clearHeight, 360);

    return () => {
      viewport.removeEventListener('transitionend', onTransitionEnd);
      window.clearTimeout(fallbackTimer);
      clearHeight();
    };
  }, [step, viewKey, fallbackOpen, catalog.loading]);

  // 弹窗保持打开期间，步骤切换、异步轮询回退或重试若卸载当前按钮使焦点落回 body，自动归位至弹窗内按钮。
  useLayoutEffect(() => {
    if (step === null) {
      wasOpenRef.current = false;
      return;
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true;
      return;
    }
    const dialog = viewportRef.current?.closest<HTMLElement>('[role="dialog"]');
    if (!dialog || dialog.contains(document.activeElement)) return;
    const target = dialog.querySelector<HTMLElement>(
      '.modal-footer button:not(:disabled), .modal-body button:not(:disabled), .modal-close-floating:not(:disabled)',
    );
    (target ?? dialog).focus();
  }, [step, viewKey, catalog.loading]);

  const authorize = async (selectedAvatar?: string) => {
    // 点击时先打开空窗，等新的一次性授权链接返回后再导航。
    const popup = window.open('about:blank', '_blank');
    if (!popup) throw new Error('Authorization popup blocked');
    popup.opener = null;
    try {
      const { authorize_url } = await startRegistration(selectedAvatar);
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

  const selectedFallbackPath = choice
    ? catalog.data?.avatars.find((item) => String(item.avatar_id) === choice)?.path
    : undefined;

  const errorBox = <InlineNotice variant="danger" role="alert">{t('ranking.action_failed')}</InlineNotice>;

  const helpNode = (
    <QuestionMarkHelp label={t('ranking.participation_help_label')} description={t('ranking.participation_help')}>
      <span>{t('ranking.participation_help')}</span>
    </QuestionMarkHelp>
  );

  const modalTitleContent = step === 'withdraw'
    ? t('ranking.withdraw_modal_title')
    : (
      <span className={styles.modalTitleTrack}>
        <span>{bound || pending ? t('ranking.participation_title') : t('ranking.join_modal_title')}</span>
        {helpNode}
        {seat && (bound || pending) && (
          <Badge variant={seat.status === 'active' ? 'success' : seat.status === 'disabled' ? 'danger' : 'neutral'}>
            {t(`ranking.${seat.status}`)}
          </Badge>
        )}
      </span>
    );

  const modalTitle = (
    <span key={viewKey} className={styles.stepTitleSwap} data-direction={direction}>
      {modalTitleContent}
    </span>
  );

  const modalFooterContent = step === 'withdraw' ? (
    <>
      <Button variant="secondary" appearance="action" disabled={Boolean(busy)} onClick={() => transitionToStep('modal', 'backward')}>
        {t('common.cancel')}
      </Button>
      <Button
        variant="danger"
        appearance="action"
        loading={busy === 'withdraw'}
        onClick={() => void run('withdraw', async () => {
          await withdrawRanking();
          prevHeightRef.current = 0;
          setDirection('none');
          setStep(null);
          await refresh(true);
        })}
      >
        {t('ranking.confirm_withdraw')}
      </Button>
    </>
  ) : bound && seat ? (
    <div className={styles.profileFooter}>
      <Button variant="danger" appearance="action" disabled={Boolean(busy)} onClick={() => transitionToStep('withdraw', 'forward')}>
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
      <Button
        variant="secondary"
        appearance="action"
        loading={busy === 'cancel'}
        disabled={Boolean(busy) && busy !== 'cancel'}
        onClick={() => void run('cancel', async () => {
          await cancelRegistration();
          prevHeightRef.current = 0;
          setDirection('none');
          setStep(null);
          await status.refresh();
        })}
      >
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
        loading={busy === 'join'}
        disabled={Boolean(busy)}
        onClick={() => void run('join', async () => {
          await authorize(choice);
          prevHeightRef.current = viewportRef.current?.offsetHeight ?? 0;
          setDirection('forward');
          setStep('modal');
        })}
      >
        {t('ranking.confirm_authorize')}
      </Button>
    </>
  );

  const modalFooter = (
    <div key={viewKey} className={styles.stepFooterSwap} data-direction={direction}>
      {modalFooterContent}
    </div>
  );

  return (
    <>
      <div className={styles.participationTriggerWrap} data-participation-failed={status.error && !seat && !status.loading ? '' : undefined}>
        {!seat && status.loading ? (
          <MainActionButton shellClassName={styles.profileShell} className={styles.profileAction} disabled>
            <LoadingSpinner size={13} />
            <span>{t('ranking.join_action')}</span>
          </MainActionButton>
        ) : status.error && !seat ? (
          <MainActionButton shellClassName={styles.profileShell} className={styles.profileAction} disabled>
            <IconCircleAlert size={14} />
            <span>{t('ranking.status_load_failed')}</span>
          </MainActionButton>
        ) : bound && seat ? (
          <MainActionButton
            shellClassName={styles.profileShell}
            className={`${styles.profileAction} ${styles.profileActionBound}`}
            aria-label={`${seat.display_name} · ${t('ranking.participation_title')}`}
            onClick={openManage}
          >
            <span className={styles.profileBoundContent}>
              <RankingAvatar size={20} url={seat.avatar_url} path={catalog.pathFor(seat.avatar_id)} defaultPath={catalog.defaultPath} />
              <span className={styles.profileTriggerName}>{seat.display_name}</span>
              <span
                className={`${styles.statusDot} ${seat.status === 'disabled' ? styles.restrictedDot : styles.activeDot}`}
                data-ranking-status-dot={seat.status}
                aria-hidden="true"
              />
            </span>
          </MainActionButton>
        ) : pending ? (
          <MainActionButton shellClassName={styles.profileShell} className={styles.profileAction} onClick={openManage}>
            <LoadingSpinner size={13} />
            <span>{t('ranking.pending_oauth')}</span>
          </MainActionButton>
        ) : (
          <MainActionButton shellClassName={styles.profileShell} className={styles.profileAction} onClick={openJoin} disabled={joinDisabled}>
            {t('ranking.join_action')}
          </MainActionButton>
        )}
      </div>

      <Modal
        open={step !== null}
        title={modalTitle}
        width={bound || pending || step === 'withdraw' ? 460 : 500}
        className={styles.participationModal}
        onClose={closeModal}
        closeDisabled={Boolean(busy)}
        footer={modalFooter}
      >
        <div ref={viewportRef} className={styles.stepViewport}>
          <div key={viewKey} ref={innerRef} className={styles.stepPanel} data-direction={direction}>
            {step === 'withdraw' ? (
              <div className={styles.modalStack}>
                <p className={styles.confirmText}>{t('ranking.withdraw_body')}</p>
                {failed && errorBox}
              </div>
            ) : bound && seat ? (
              <div className={styles.modalStack}>
                {failed && errorBox}
                <div className={styles.profileIdentity}>
                  <RankingAvatar size={52} url={seat.avatar_url} path={catalog.pathFor(seat.avatar_id)} defaultPath={catalog.defaultPath} />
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
                    <dd>{formatRankingTime(lastSync, timezone)}</dd>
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
                <p className={styles.confirmText}>{t('ranking.join_confirm_intro')}</p>
                <ul className={styles.joinRulesList}>
                  <li>{t('ranking.join_rule_no_fake')}</li>
                  <li>{t('ranking.join_rule_no_ads')}</li>
                </ul>
                <InlineNotice variant="warning">{t('ranking.join_rule_ban_notice')}</InlineNotice>

                <div className={styles.fallbackSection} data-ranking-fallback-avatar="">
                  <button
                    type="button"
                    className={styles.fallbackToggle}
                    aria-expanded={fallbackOpen}
                    onClick={toggleFallback}
                  >
                    <span className={styles.fallbackToggleInfo}>
                      <span className={styles.fallbackToggleTitle}>{t('ranking.fallback_avatar')}</span>
                      <span className={styles.fallbackToggleHint}>{t('ranking.fallback_avatar_hint')}</span>
                    </span>
                    <span className={styles.fallbackToggleRight}>
                      {choice && (
                        <span className={styles.fallbackSelectedChip}>
                          <RankingAvatar path={selectedFallbackPath} defaultPath={catalog.defaultPath} size={20} />
                          <span>#{choice}</span>
                        </span>
                      )}
                      <span className={styles.fallbackChevron} data-open={fallbackOpen} aria-hidden="true">
                        <IconChevronDown size={16} />
                      </span>
                    </span>
                  </button>

                  {fallbackOpen && (
                    <div className={styles.fallbackBody}>
                      {catalog.loading ? (
                        <div className={styles.busy}><LoadingSpinner size={22} /></div>
                      ) : catalog.error ? (
                        <InlineNotice
                          variant="danger"
                          role="alert"
                          className={styles.fallbackErrorNotice}
                          action={
                            <Button size="sm" variant="secondary" appearance="action" onClick={() => void catalog.refresh()}>
                              {t('common.retry')}
                            </Button>
                          }
                        >
                          {t('ranking.load_failed')}
                        </InlineNotice>
                      ) : (
                        <div
                          ref={avatarGridRef}
                          className={styles.avatarGrid}
                          onScroll={(e) => {
                            avatarScrollTopRef.current = e.currentTarget.scrollTop;
                          }}
                        >
                          {catalog.data?.avatars.map((item) => {
                            const id = String(item.avatar_id);
                            const selected = choice === id;
                            return (
                              <button
                                type="button"
                                key={item.avatar_id}
                                className={styles.choice}
                                aria-pressed={selected}
                                aria-label={t('ranking.avatar', { id: item.avatar_id })}
                                onClick={() => setChoice((prev) => (prev === id ? undefined : id))}
                              >
                                <RankingAvatar path={item.path} defaultPath={catalog.defaultPath} size={42} />
                              </button>
                            );
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </Modal>
    </>
  );
}
