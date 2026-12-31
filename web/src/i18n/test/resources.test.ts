import { describe, expect, it } from 'vitest';
import i18n, { SUPPORTED_LANGUAGES } from '../index';

type Messages = { [key: string]: string | Messages };

const entries = (messages: Messages, prefix = ''): [string, string][] => (
  Object.entries(messages).flatMap(([key, value]) => {
    const path = prefix ? `${prefix}.${key}` : key;
    return typeof value === 'string' ? [[path, value]] : entries(value, path);
  })
);
const placeholders = (message: string) => (message.match(/\{\{[^{}]+\}\}/g) ?? []).sort();
const english = Object.fromEntries(entries(i18n.getResourceBundle('en', 'translation')));

const criticalMessages = [
  {
    key: 'usage_stats.credentials_quota_reset_message_prompt',
    en: 'Consume 1 credit to reset now?',
    zh: '是否消耗 1 次立即重置？',
    'zh-TW': '是否消耗 1 次立即重置？',
    ru: 'Потратить 1 кредит и сбросить лимит сейчас?',
  },
  {
    key: 'usage_stats.credentials_quota_reset_recovery_failed',
    en: 'Quota reset. Restore the account in CPA. Do not reset again',
    zh: '限额已重置，勿重复。请在 CPA 手动恢复账号',
    'zh-TW': '限額已重設，勿重複。請在 CPA 手動恢復帳號',
    ru: 'Лимит сброшен. Восстановите аккаунт в CPA без повторного сброса',
  },
  {
    key: 'auth.session_expired',
    en: 'Your session expired. Please sign in again.',
    zh: '登录状态已失效，请重新登录。',
    'zh-TW': '登入狀態已失效，請重新登入。',
    ru: 'Сеанс истёк. Войдите снова.',
  },
] as const;

describe('i18n resources', () => {
  it.each(SUPPORTED_LANGUAGES)('provides nonempty messages and matching interpolation parameters in %s', (language) => {
    const translated = Object.fromEntries(entries(i18n.getResourceBundle(language, 'translation')));
    const expected = { ...english };
    if (language === 'ru') {
      for (const [key, message] of Object.entries(english)) {
        if (!key.endsWith('_other')) continue;
        expected[key.replace(/_other$/, '_few')] = message;
        expected[key.replace(/_other$/, '_many')] = message;
      }
    }
    expect(Object.keys(translated).sort()).toEqual(Object.keys(expected).sort());
    for (const [key, message] of Object.entries(translated)) {
      expect(message.trim(), `${language}:${key}`).not.toBe('');
      expect(placeholders(message), `${language}:${key}`).toEqual(placeholders(expected[key]));
    }
  });

  it.each([[1, '1 час'], [2, '2 часа'], [5, '5 часов'], [21, '21 час']])(
    'formats a Russian hour count of %i',
    (count, message) => {
      expect(i18n.t('usage_stats.range_custom_hours_count', { lng: 'ru', count })).toBe(message);
    },
  );

  it.each(criticalMessages)('preserves the safety meaning of $key', ({ key, ...expected }) => {
    expect(Object.fromEntries(SUPPORTED_LANGUAGES.map((language) => [
      language,
      i18n.getResource(language, 'translation', key),
    ]))).toEqual(expected);
  });
});
