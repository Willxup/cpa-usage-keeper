import type { SupportedLanguage } from '@/i18n';
import { en } from './en';
import { ru } from './ru';
import type { ReviewCopy } from './types';
import { zh } from './zh';
import { zhTW } from './zhTW';

export const REVIEW_COPY: Record<SupportedLanguage, ReviewCopy> = { en, zh, 'zh-TW': zhTW, ru };
export * from './types';
