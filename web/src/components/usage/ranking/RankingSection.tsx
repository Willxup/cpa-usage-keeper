import { useCallback, useImperativeHandle, useRef, type Ref } from 'react';
import { RankingLeaderboardCard, type RankingHandle } from './RankingLeaderboardCard';
import { RankingParticipationCard } from './RankingParticipationCard';
import { fetchRankingStatus } from './rankingApi';
import { useAvatarCatalog, useRankingResource } from './useRankingResource';
import styles from './RankingSection.module.scss';

export type { RankingHandle } from './RankingLeaderboardCard';
export function RankingSection({
  ref,
  timezone,
  onAuthRequired,
}: {
  ref?: Ref<RankingHandle>;
  timezone?: string;
  onAuthRequired?: () => void;
}) {
  const board = useRef<RankingHandle>(null);
  const catalog = useAvatarCatalog(onAuthRequired);
  const status = useRankingResource(fetchRankingStatus, onAuthRequired);
  const refreshStatus = status.refresh;
  const refresh = useCallback(async (force = false) => {
    await Promise.all([refreshStatus(), board.current?.refresh(force)]);
  }, [refreshStatus]);
  useImperativeHandle(ref, () => ({ refresh }), [refresh]);
  const seat = status.data;
  return <div className={styles.section}>
    <RankingLeaderboardCard
      ref={board}
      catalog={catalog}
      onAuthRequired={onAuthRequired}
      highlightClientId={seat?.status === 'active' || seat?.status === 'disabled' ? seat.client_id : undefined}
      action={<RankingParticipationCard status={status} catalog={catalog} timezone={timezone} refresh={refresh} onAuthRequired={onAuthRequired} />}
    />
  </div>;
}
