import { useCallback, useEffect, useState } from 'react';
import { isCPAMCEmbed } from '@/embed/cpamcEmbed';
import { apiFetch, apiPath } from '@/lib/api';
import { normalizeGitHubAvatarURL } from './rankingApi';
import styles from './RankingSection.module.scss';

export function RankingAvatar({
  url,
  path,
  defaultPath,
  size,
}: {
  url?: string | null;
  path?: string;
  defaultPath?: string;
  size: number;
}) {
  const githubSrc = normalizeGitHubAvatarURL(url);
  const sourceKey = `${githubSrc ?? ''}\0${path ?? ''}\0${defaultPath ?? ''}`;
  const [failure, setFailure] = useState<{ key: string; failed: string[] }>({ key: sourceKey, failed: [] });
  const failed = failure.key === sourceKey ? failure.failed : [];

  const markFailed = useCallback((token: string) => {
    setFailure((current) => {
      const list = current.key === sourceKey ? current.failed : [];
      return list.includes(token) ? current : { key: sourceKey, failed: [...list, token] };
    });
  }, [sourceKey]);

  const useGitHub = Boolean(githubSrc && !failed.includes(githubSrc));
  const catalogCandidates = [path, defaultPath]
    .filter((value, index, list): value is string => Boolean(value) && list.indexOf(value) === index);
  const activeCatalogPath = useGitHub
    ? undefined
    : catalogCandidates.find((candidate) => !failed.includes(`catalog:${candidate}`));
  const catalogUrl = activeCatalogPath ? apiPath(`/ranking/avatars/${activeCatalogPath}`) : undefined;
  const embedded = isCPAMCEmbed() || import.meta.env.MODE === 'demo';
  const [image, setImage] = useState<{ url: string; blob: string }>();

  useEffect(() => {
    if (!catalogUrl || !activeCatalogPath || !embedded) return;
    // img 不能附加嵌入会话头；仅在回退到内置头像且处于 CPAMC 下时用同源鉴权请求取图。
    const controller = new AbortController();
    let blobURL: string | undefined;
    void apiFetch(catalogUrl, { signal: controller.signal }).then(async (res) => {
      if (!res.ok) {
        if (!controller.signal.aborted) markFailed(`catalog:${activeCatalogPath}`);
        return;
      }
      const blob = await res.blob();
      if (controller.signal.aborted) return;
      blobURL = URL.createObjectURL(blob);
      setImage({ url: catalogUrl, blob: blobURL });
    }).catch(() => {
      if (!controller.signal.aborted) markFailed(`catalog:${activeCatalogPath}`);
    });
    return () => {
      controller.abort();
      if (blobURL) URL.revokeObjectURL(blobURL);
    };
  }, [activeCatalogPath, catalogUrl, embedded, markFailed]);

  if (useGitHub && githubSrc) {
    return (
      <img
        key={githubSrc}
        className={styles.avatar}
        src={githubSrc}
        width={size}
        height={size}
        alt=""
        referrerPolicy="no-referrer"
        onError={() => markFailed(githubSrc)}
      />
    );
  }

  const catalogSrc = embedded
    ? (image?.url === catalogUrl ? image?.blob : undefined)
    : catalogUrl;

  return catalogSrc ? (
    <img
      key={catalogSrc}
      className={styles.avatar}
      src={catalogSrc}
      width={size}
      height={size}
      alt=""
      onError={() => {
        if (activeCatalogPath) markFailed(`catalog:${activeCatalogPath}`);
      }}
    />
  ) : (
    <span className={styles.avatar} style={{ width: size, height: size }} aria-hidden="true" />
  );
}
