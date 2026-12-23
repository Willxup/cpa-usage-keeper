export const getOverviewDisplayLoading = ({ loading, hasUsage }: { loading: boolean; hasUsage: boolean }) => loading && !hasUsage;

export const getCurrentOverviewUsage = <T>(
  usage: T | null,
  currentQueryKey: string | null,
  loadedQueryKey: string | null,
): T | null => {
  if (!usage || !currentQueryKey || loadedQueryKey !== currentQueryKey) {
    return null;
  }
  return usage;
};
