import React from 'react';
import '@/i18n';
import { describe, expect, it, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import { ApiKeySettingsCard, copyApiKeyToClipboard } from '../ApiKeySettingsCard';
import type { CpaApiKeySettingsItem } from '@/lib/types';

const apiKeys: CpaApiKeySettingsItem[] = [
  { sourceType: 'native', accessProvider: '', id: '9007199254740993', apiKey: 'sk-alpha123456', keyAlias: 'Primary', displayKey: 'sk-*********123456', label: 'Primary', lastSyncedAt: '2026-05-13T00:00:00Z' },
  { sourceType: 'native', accessProvider: '', id: '9007199254740994', apiKey: 'sk-beta654321', keyAlias: '', displayKey: 'sk-*********654321', label: 'sk-*********654321', lastSyncedAt: null },
];

const renderCard = (props: Partial<React.ComponentProps<typeof ApiKeySettingsCard>> = {}) => renderToStaticMarkup(
  <ApiKeySettingsCard
    apiKeys={apiKeys}
    loading={false}
    savingId={null}
    onSaveAlias={() => undefined}
    {...props}
  />,
);

const countOccurrences = (text: string, value: string) => text.split(value).length - 1;

describe('ApiKeySettingsCard', () => {
  it('renders alias, masked key, and string ids without local ids by default', () => {
    const html = renderCard();

    expect(countOccurrences(html, 'API Key Settings')).toBe(1);
    expect(html).toContain('Primary');
    expect(html).toContain('sk-*********123456');
    expect(html).toContain('sk-*********654321');
    expect(html).not.toContain('sk-alpha123456');
    expect(html).not.toContain('sk-beta654321');
    expect(html).toContain('aria-label="Show API key"');
    expect(countOccurrences(html, 'aria-label="Copy"')).toBe(2);
    expect(html).not.toContain('title="sk-*********123456"');
    expect(html).toContain('type="search"');
    expect(html).not.toContain('9007199254740993');
    expect(html).not.toContain('Local ID');
  });

  it('uses credential counts and a short permissions action for native keys', () => {
    const html = renderCard({ apiKeys: apiKeys.map((key, index) => ({ ...key, credentialCount: index + 1 })) });
    expect(html).toContain('Visible credentials');
    expect(html).toContain('1 credential</strong>');
    expect(html).toContain('2 credentials</strong>');
    expect(countOccurrences(html, 'Permissions')).toBe(2);
  });

  it('renders third-party aliases and safe source text with only the shared edit action', () => {
    const html = renderCard({ apiKeys: [{
      id: '7', sourceType: 'plugin', accessProvider: 'plugin:external-plugin:auth-provider',
      keyAlias: 'External team', displayKey: 'Third-party Identity #7', label: 'External team', lastSyncedAt: null,
    }] });
    expect(html).toContain('Third-party');
    expect(html).toContain('External team');
    expect(html).toContain('Third-party Identity #7');
    expect(html).toContain('external-plugin:auth-provider');
    expect(html).not.toContain('plugin:external-plugin');
    expect(html).not.toContain('aria-label="Copy"');
    expect(html).not.toContain('aria-label="Show API key"');
    expect(html).not.toContain('<time');
    expect(html).not.toContain('type="text"');
  });

  it('copies the raw key value', async () => {
    const writes: string[] = [];

    await copyApiKeyToClipboard(apiKeys[0].apiKey, { clipboard: { writeText: async (value) => { writes.push(value); } } });

    expect(writes).toEqual(['sk-alpha123456']);
  });

  it.each(['unavailable', 'blocked'])('uses textarea copy when Clipboard API is %s', async (state) => {
    const textarea = {
      value: '',
      readOnly: false,
      style: {},
      setAttribute: vi.fn(),
      focus: vi.fn(),
      select: vi.fn(),
      remove: vi.fn(),
    };
    const documentRef = {
      body: { appendChild: vi.fn() },
      createElement: vi.fn(() => textarea),
      execCommand: vi.fn(() => true),
    };

    const writeText = vi.fn(async () => { throw new Error('blocked'); });
    await copyApiKeyToClipboard(apiKeys[0].apiKey, {
      document: documentRef,
      clipboard: state === 'blocked' ? { writeText } : undefined,
    });
    expect(writeText).toHaveBeenCalledTimes(state === 'blocked' ? 1 : 0);

    expect(textarea.value).toBe('sk-alpha123456');
    expect(documentRef.body.appendChild).toHaveBeenCalledWith(textarea);
    expect(documentRef.execCommand).toHaveBeenCalledWith('copy');
    expect(textarea.remove).toHaveBeenCalledTimes(1);
  });

  it('renders empty and loading states', () => {
    expect(renderCard({ apiKeys: [], loading: true })).toContain('Loading...');
    expect(renderCard({ apiKeys: [], loading: false })).toContain('No API keys available yet.');
  });
});
