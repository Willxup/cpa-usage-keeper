import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isSupportedLanguage } from '@/i18n';
import { REVIEW_COPY } from './copy';
import { WrappedReview } from './WrappedReview';

const REVIEW_YEAR = 2026;
/** 过了一月就收起入口。 */
const VISIBLE_UNTIL = Date.UTC(REVIEW_YEAR + 1, 1, 1);
const SEEN_KEY = `cpa-usage-keeper-wrapped-${REVIEW_YEAR}-seen`;

function readSeen(): boolean {
  try {
    return window.localStorage.getItem(SEEN_KEY) === '1';
  } catch {
    return true; // 存不下就不再提示，免得每次打开都打扰用户
  }
}

function markSeen() {
  try {
    window.localStorage.setItem(SEEN_KEY, '1');
  } catch { /* 存储不可用时仍可打开回顾 */ }
}

/** 页头的礼物按钮，第一次打开前显示星光和红点。 */
export function WrappedEntry({ className, dotClassName }: { className: string; dotClassName: string }) {
  const { i18n } = useTranslation();
  const [open, setOpen] = useState(false);
  const [seen, setSeen] = useState(readSeen);
  const [visible] = useState(() => Date.now() < VISIBLE_UNTIL);
  if (!visible) return null;
  const label = REVIEW_COPY[isSupportedLanguage(i18n.language) ? i18n.language : 'en'].controls.open;
  return <>
    <button type="button" className={seen ? className : `${className} kw-gift-unseen`} aria-label={label} title={label} onClick={() => {
      markSeen();
      setSeen(true);
      setOpen(true);
    }}>
      <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M4 12v8h16v-8M2.500 7.500h19V12h-19zM12 7.500V20M12 7.500C10 2.500 5.500 3 5.500 5.500S9 7.500 12 7.500zM12 7.500c2-5 6.500-4.500 6.500-2S15 7.500 12 7.500z" />
      </svg>
      {!seen && <span className={dotClassName} />}
    </button>
    {open && <WrappedReview year={REVIEW_YEAR} onClose={() => setOpen(false)} />}
  </>;
}
