import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/Button';
import { Card } from '@/components/ui/Card';
import { Input } from '@/components/ui/Input';
import { LanguageSwitcher } from '@/components/ui/LanguageSwitcher';
import { useScopedToast } from '@/hooks/useScopedToast';
import { useThemeStore } from '@/stores';
import type { Theme } from '@/types';
import { BrandLink } from '@/components/BrandLink';
import { mountLoginBackdrop } from './loginBackdrop';
import styles from './LoginPage.module.scss';

type LoginMode = 'admin' | 'api_key';

const THEME_OPTIONS: ReadonlyArray<{ value: Theme; labelKey: string }> = [
  { value: 'white', labelKey: 'usage_stats.theme_light' },
  { value: 'dark', labelKey: 'usage_stats.theme_dark' },
  { value: 'auto', labelKey: 'usage_stats.theme_auto' },
];

type LoginErrors = {
  adminError?: string;
  apiKeyError?: string;
};

interface LoginPageProps extends LoginErrors {
  loading?: boolean;
  oidcEnabled?: boolean;
  onOIDCLogin?: () => Promise<void>;
  onPasswordSubmit: (password: string) => Promise<void>;
  onAPIKeySubmit: (apiKey: string) => Promise<void>;
}

export const getLoginErrorForMode = (mode: LoginMode, { adminError = '', apiKeyError = '' }: LoginErrors) => (
  mode === 'api_key' ? apiKeyError : adminError
);

export function LoginBackdrop() {
  const backdropRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const backdrop = backdropRef.current;
    const canvas = canvasRef.current;
    if (!backdrop || !canvas) return;
    return mountLoginBackdrop(backdrop, canvas);
  }, []);

  return (
    <div ref={backdropRef} className={styles.backdrop} aria-hidden="true">
      <span className={styles.coolGlow} />
      <span className={styles.greenGlow} />
      <span className={styles.warmGlow} />
      <canvas ref={canvasRef} className={styles.flowCanvas} />
    </div>
  );
}

export function LoginPage({ loading = false, oidcEnabled = false, onOIDCLogin, adminError = '', apiKeyError = '', onPasswordSubmit, onAPIKeySubmit }: LoginPageProps) {
  const { t } = useTranslation();
  const theme = useThemeStore((state) => state.theme);
  const setTheme = useThemeStore((state) => state.setTheme);
  const [mode, setMode] = useState<LoginMode>('admin');
  const [password, setPassword] = useState('');
  const [apiKey, setApiKey] = useState('');
  const activeError = getLoginErrorForMode(mode, { adminError, apiKeyError });
  useScopedToast(!loading && activeError);
  const themeOptions = useMemo(
    () => THEME_OPTIONS.map((option) => ({ ...option, label: t(option.labelKey) })),
    [t]
  );

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (mode === 'api_key') {
      await onAPIKeySubmit(apiKey);
      return;
    }
    await onPasswordSubmit(password);
  };

  const canSubmit = mode === 'api_key' ? Boolean(apiKey.trim()) : Boolean(password.trim());

  return (
    <div className={styles.pageShell} data-keeper-page="login">
      <div className={styles.frame}>
        <div className={styles.utilityDock}>
          <LanguageSwitcher className={styles.languageSwitcher} />
          <div className={styles.themeSwitcher} role="tablist" aria-label={t('usage_stats.theme_switch')}>
            {themeOptions.map((option) => {
              const active = theme === option.value;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={`${styles.themePill} ${active ? styles.themePillActive : ''}`.trim()}
                  onClick={() => setTheme(option.value)}
                >
                  {option.label}
                </button>
              );
            })}
          </div>
        </div>
        <div className={styles.brandBlock}>
          <BrandLink className={styles.eyebrow} />
          <h1 className={styles.title}>{t('auth.login_title')}</h1>
          <p className={styles.subtitle}>{t('auth.login_subtitle')}</p>
        </div>

        <Card className={`${styles.loginCard} ${mode === 'api_key' && oidcEnabled && onOIDCLogin ? styles.loginCardOIDCSpace : ''}`.trim()}>
          <div className={styles.cardHeader}>
            <span className={styles.cardKicker}>{t('auth.console_kicker')}</span>
            <h2 className={styles.cardTitle}>{t('auth.console_title')}</h2>
          </div>

          <div className={styles.tabs} role="tablist" aria-label={t('auth.login_method')}>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'admin'}
              className={`${styles.tab} ${mode === 'admin' ? styles.tabActive : ''}`.trim()}
              onClick={() => setMode('admin')}
              disabled={loading}
            >
              {t('auth.admin_tab')}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mode === 'api_key'}
              className={`${styles.tab} ${mode === 'api_key' ? styles.tabActive : ''}`.trim()}
              onClick={() => setMode('api_key')}
              disabled={loading}
            >
              {t('auth.api_key_tab')}
            </button>
          </div>

          <form className={styles.form} onSubmit={(event) => void handleSubmit(event)}>
            {mode === 'api_key' ? (
              <Input
                type="password"
                autoComplete="off"
                className={styles.input}
                label={t('auth.api_key_label')}
                placeholder={t('auth.api_key_placeholder')}
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
                invalid={Boolean(activeError)}
                disabled={loading}
              />
            ) : (
              <Input
                type="password"
                autoComplete="current-password"
                className={styles.input}
                label={t('auth.password_label')}
                placeholder={t('auth.password_placeholder')}
                value={password}
                onChange={(event) => setPassword(event.target.value)}
                invalid={Boolean(activeError)}
                disabled={loading}
              />
            )}
            <Button type="submit" size="md" fullWidth loading={loading} disabled={!canSubmit}>
              {mode === 'api_key' ? t('auth.api_key_login_submit') : t('auth.login_submit')}
            </Button>
            {mode === 'admin' && oidcEnabled && onOIDCLogin && (
              <Button type="button" variant="secondary" size="md" fullWidth loading={loading} onClick={() => void onOIDCLogin()}>
                {t('auth.oidc_login_submit')}
              </Button>
            )}
          </form>
        </Card>
      </div>
    </div>
  );
}
