import type { ReactNode } from 'react';
import styles from './PageShell.module.scss';

export type PageShellMode = 'standalone' | 'embedded';

export interface PageShellProps {
  page: 'usage' | 'key-viewer';
  mode?: PageShellMode;
  header: ReactNode;
  className?: string;
  containerClassName?: string;
  children: ReactNode;
}

export function PageShell({
  page,
  mode = 'standalone',
  header,
  className,
  containerClassName,
  children,
}: PageShellProps) {
  const shellClassName = [
    styles.pageShell,
    mode === 'embedded' ? styles.embedded : styles.standalone,
    className,
  ]
    .filter(Boolean)
    .join(' ');
  const resolvedContainerClassName = [styles.container, containerClassName].filter(Boolean).join(' ');

  return (
    <div className={shellClassName} data-keeper-page={page}>
      <div className={styles.pageFrame}>
        {header}
        <main className={styles.contentColumn}>
          <div className={resolvedContainerClassName}>
            {children}
          </div>
        </main>
      </div>
    </div>
  );
}
