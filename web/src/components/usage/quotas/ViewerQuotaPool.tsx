import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ViewerQuotaAccount } from '@/lib/types';
import { QuestionMarkHelp } from '@/components/ui/QuestionMarkHelp';
import { POOL_DEFAULT_BURN_HOURS, POOL_PROVIDERS, POOL_WINDOW_SECONDS, poolRange, poolWindowAnchor } from './quotaPool';
import { QuotaPoolCard, buildPoolView } from './QuotaPoolSection';
import type { PoolAccountHistory } from './useQuotaPoolHistory';
import styles from './QuotaPoolSection.module.scss';

const windowMs = POOL_WINDOW_SECONDS.weekly * 1000;

function viewerPoolAccount(account: ViewerQuotaAccount): PoolAccountHistory {
  return {
    id: account.id,
    label: account.label,
    provider: account.provider.toLowerCase(),
    cycles: account.history?.map((cycle) => ({
      start: Date.parse(cycle.start), end: Date.parse(cycle.end), reset: Date.parse(cycle.reset_at), windowMs,
      points: cycle.points.map((point) => ({ t: Date.parse(point.at), v: point.remaining_percent })),
    })) ?? null,
  };
}

// The admin pool's weekly cards without controls or per-key data, drawn only
// from the allowlisted viewer response.
export function ViewerQuotaPool({ accounts, now: clock }: { accounts: ViewerQuotaAccount[]; now: number }) {
  const { t } = useTranslation();
  const now = Math.floor(clock / 60_000) * 60_000;
  const burnHours = POOL_DEFAULT_BURN_HOURS.weekly;
  const { range, views } = useMemo(() => {
    const members = accounts.map(viewerPoolAccount);
    const range = poolRange(now, 'weekly', 0, poolWindowAnchor(members.map((member) => member.cycles), now));
    const views = POOL_PROVIDERS.map((provider) => buildPoolView(provider, members, now, range, 'weekly', burnHours, 1)).filter((view) => view.total > 0);
    return { range, views };
  }, [accounts, now, burnHours]);
  if (views.length === 0) return null;
  return <section className={styles.section} aria-labelledby="quota-pool-heading">
    <div className={styles.title}><h2 id="quota-pool-heading">{t('key_quota.pool_title')}</h2><QuestionMarkHelp label={t('key_quota.pool_title')} description={t('key_quota.pool_note')}>{t('key_quota.pool_note')}</QuestionMarkHelp></div>
    {views.map((view) => <QuotaPoolCard key={view.provider} view={view} mode="remaining" now={now} range={range} window="weekly" burnHours={burnHours} estimate={null} />)}
  </section>;
}
