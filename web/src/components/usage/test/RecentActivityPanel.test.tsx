import { type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import '@/i18n';
import { RecentActivityPanel } from '../RecentActivityPanel';
import { buildUsageActivityFixture } from './activityFixtures';

const renderPanel = (props: Partial<ComponentProps<typeof RecentActivityPanel>> = {}) => renderToStaticMarkup(
  <RecentActivityPanel activity={null} loading={false} window="day" windowIsCurrent
    requestIdentity="admin::day" onWindowChange={vi.fn()} {...props} />,
);

describe('RecentActivityPanel', () => {
  it('keeps the title and selectable window above loading, empty and local error states', () => {
    const loading = renderPanel({ loading: true, window: 'week' });
    expect(loading).toContain('Recent Activity');
    expect(loading).toContain('aria-pressed="true">Week</button>');
    expect(loading).toContain('aria-busy="true"');
    expect(loading).not.toContain('No activity data.');

    const empty = renderPanel({ activity: { ...buildUsageActivityFixture(), total_success: 0, total_failure: 0 } });
    expect(empty).toContain('No activity data.');
    expect(empty).not.toContain('role="grid"');

    const error = renderPanel({ error: 'ACTIVITY_LOAD_FAILED' });
    expect(error).toContain('data-load-failure');
    expect(error).not.toContain('Retry');
    expect(error).toContain('>Unable to load recent activity.</strong>');
    expect(error).not.toContain('ACTIVITY_LOAD_FAILED');
    expect(error).not.toContain('No activity data.');
  });

  it('keeps the last summaries and one project-time header during a refresh', () => {
    const activity = buildUsageActivityFixture('day', '2026-07-01T00:00:00Z', 'Asia/Shanghai');
    const html = renderPanel({ activity, loading: true });
    const range = '07/01 08:00 – 07/02 08:00';
    expect(html.split(range)).toHaveLength(2);
    expect(html.indexOf(range)).toBeLessThan(html.indexOf('>Day</button>'));
    expect(html).toContain('Token Activity');
    expect(html).toContain('>2.30K</strong>');
    expect(html).toContain('Request success');
    expect(html).toContain('>87.30%</strong>');
    expect(html).toContain('Success 110, Failed 16');
    expect(html).toContain('aria-busy="true"');
    expect(html.match(/role="gridcell"/g)).toHaveLength(52 + 364);
  });
});
