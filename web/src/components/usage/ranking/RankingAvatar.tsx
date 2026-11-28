import { useEffect, useState } from 'react';
import { isCPAMCEmbed } from '@/embed/cpamcEmbed';
import { apiFetch, apiPath } from '@/lib/api';
import styles from './RankingSection.module.scss';

export function RankingAvatar({ path, size }: { path?: string; size: number }) {
  const url = path ? apiPath(`/ranking/avatars/${path}`) : undefined;
  const embedded = isCPAMCEmbed();
  const [image, setImage] = useState<{ url: string; blob: string }>();
  useEffect(() => {
    if (!url || !embedded) return;
    // img 不能附加嵌入会话头；仅在 CPAMC 下用同源鉴权请求取图，不把令牌放入 URL。
    const controller = new AbortController();
    let blobURL: string | undefined;
    void apiFetch(url, { signal: controller.signal }).then(async (res) => {
      if (!res.ok) return;
      const blob = await res.blob();
      if (controller.signal.aborted) return;
      blobURL = URL.createObjectURL(blob);
      setImage({ url, blob: blobURL });
    }).catch(() => { /* 头像不可用不妨碍榜单展示。 */ });
    return () => { controller.abort(); if (blobURL) URL.revokeObjectURL(blobURL); };
  }, [url, embedded]);
  const src = embedded ? (image?.url === url ? image?.blob : undefined) : url;
  return src ? <img className={styles.avatar} src={src} width={size} height={size} alt="" />
    : <span className={styles.avatar} style={{ width: size, height: size }} aria-hidden="true" />;
}
