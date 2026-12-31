import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { isSupportedLanguage } from '@/i18n';
import { fetchReviewHighlights, fetchReviewSummary, type ReviewHighlights, type ReviewSummary } from './api';
import { REVIEW_COPY } from './copy';
import { createPlayer, type Player } from './player/player';
import { buildReview } from './review';
import './wrapped.scss';

interface WrappedReviewProps {
  year: number;
  onClose: () => void;
}

type Status = 'loading' | 'failed' | 'empty' | 'ready';

/** 在弹窗里播放年度回顾。亮点要扫描原始请求，晚到时再补进播放器。 */
export function WrappedReview({ year, onClose }: WrappedReviewProps) {
  const { i18n } = useTranslation();
  const copy = REVIEW_COPY[isSupportedLanguage(i18n.language) ? i18n.language : 'en'];
  const dialogRef = useRef<HTMLDialogElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const playerRef = useRef<Player | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [summary, setSummary] = useState<ReviewSummary | null>(null);
  const [highlights, setHighlights] = useState<ReviewHighlights | null>(null);
  const [failed, setFailed] = useState(false);
  const review = useMemo(() => (summary && summary.days > 0 && summary.totals.total_tokens > 0 ? buildReview(summary, highlights) : null), [summary, highlights]);
  const status: Status = failed ? 'failed' : !summary ? 'loading' : review ? 'ready' : 'empty';

  // 用 layout effect：必须赶在节点移除之前 close，浏览器才会把焦点还给入口按钮。
  useLayoutEffect(() => {
    const dialog = dialogRef.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchReviewSummary(year, controller.signal).then(setSummary).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    // 亮点取不到时只少几幕，不影响播放。
    fetchReviewHighlights(year, controller.signal).then(setHighlights).catch(() => {});
    return () => controller.abort();
  }, [year, attempt]);

  // 播放器只随汇总数据创建一次；亮点到达后走 update，不打断正在看的画面。
  const latest = useRef({ review, onClose });
  useEffect(() => { latest.current = { review, onClose }; });
  const ready = review !== null;
  useEffect(() => {
    if (!ready || !rootRef.current) return;
    const player = createPlayer(rootRef.current, { review: latest.current.review!, copy, onClose: () => latest.current.onClose() });
    playerRef.current = player;
    return () => {
      playerRef.current = null;
      player.destroy();
    };
  }, [ready, copy]);
  useEffect(() => {
    if (highlights && latest.current.review) playerRef.current?.update(latest.current.review);
  }, [highlights]);

  const retry = () => {
    setFailed(false);
    setAttempt((value) => value + 1);
  };
  return createPortal(
    <dialog ref={dialogRef} className="kw-dialog" aria-label={copy.controls.open} onCancel={(event) => {
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      onClose();
    }} onMouseDown={(event) => {
      // 弹窗内都有子元素盖着，点到对话框本身就是点了背景；和 Keeper 其他弹窗一样按下即关。
      if (event.target !== event.currentTarget) return;
      event.preventDefault(); // 否则焦点会落到页面上，回不到入口按钮
      onClose();
    }}>
      {status === 'ready' ? <div ref={rootRef} className="kw-root" /> : (
        <div className="kw-notice" role={status === 'failed' ? 'alert' : 'status'}>
          <p>{copy.controls[status]}</p>
          <div>
            {status === 'failed' && <button type="button" onClick={retry}>{copy.controls.retry}</button>}
            <button type="button" onClick={onClose}>{copy.controls.close}</button>
          </div>
        </div>
      )}
    </dialog>,
    document.body,
  );
}
