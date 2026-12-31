import './styles/global.scss';
// 预先加载基础组件层样式，确保其 CSS Modules 顺序恒定排在业务页面之前，避免等权重覆盖倒置。
import './components/ui';
import { StrictMode, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { I18nextProvider } from 'react-i18next';
import { ToastViewport } from './components/ui/ToastViewport';
import { StartupGate } from './StartupGate';
import i18n from './i18n';
import faviconUrl from './assets/keeper-icon.svg';
import { useThemeStore } from './stores';

document.documentElement.lang = i18n.language;
i18n.on('languageChanged', (language) => { document.documentElement.lang = language; });

const faviconEl = document.querySelector<HTMLLinkElement>('link[rel="icon"]') ?? document.createElement('link');
faviconEl.rel = 'icon';
faviconEl.type = 'image/svg+xml';
faviconEl.href = faviconUrl;
if (!faviconEl.parentNode) {
  document.head.appendChild(faviconEl);
}

function Root() {
  const initializeTheme = useThemeStore((state) => state.initializeTheme);

  useEffect(() => {
    try {
      const storage = window.localStorage;
      storage.removeItem('cli-proxy-usage-ranking-preferences-v1');
      storage.removeItem('cli-proxy-usage-ranking-scope-v1');
      if (storage.getItem('cli-proxy-usage-tab-v1') === 'ranking') {
        storage.removeItem('cli-proxy-usage-tab-v1');
      }
    } catch {
      // 浏览器拒绝存储访问时，结束废弃排名偏好的清理。
    }
  }, []);

  useEffect(() => initializeTheme(), [initializeTheme]);

  return (
    <>
      <StartupGate />
      <ToastViewport />
    </>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <I18nextProvider i18n={i18n}>
      <Root />
    </I18nextProvider>
  </StrictMode>
);
