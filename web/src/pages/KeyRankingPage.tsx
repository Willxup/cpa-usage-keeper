import { useRef, useState } from 'react';
import { RankingLeaderboardCard, type RankingHandle } from '@/components/usage/ranking/RankingLeaderboardCard';
import { RefreshStatusChip, type RefreshStatus } from '@/components/usage/RefreshStatusChip';
import styles from '@/components/usage/ranking/RankingSection.module.scss';
import { useAvatarCatalog } from '@/components/usage/ranking/useRankingResource';
import { KeyViewerShell, type KeyViewerPageProps } from '@/features/key-viewer/KeyViewerShell';

export function KeyRankingPage(props: KeyViewerPageProps) {
  const board = useRef<RankingHandle>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [refreshStatus, setRefreshStatus] = useState<RefreshStatus | null>(null);
  const catalog = useAvatarCatalog(props.onAuthRequired);
  const refresh = async () => {
    setRefreshing(true);
    try { await board.current?.refresh(true); } finally { setRefreshing(false); }
  };
  return <KeyViewerShell {...props} activePage="ranking" refreshing={refreshing} onRefresh={() => void refresh()}
    status={refreshStatus && <RefreshStatusChip status={refreshStatus} />}>
    <div className={styles.section}>
      <RankingLeaderboardCard ref={board} catalog={catalog} onAuthRequired={props.onAuthRequired} onRefreshStatus={setRefreshStatus} />
    </div>
  </KeyViewerShell>;
}
