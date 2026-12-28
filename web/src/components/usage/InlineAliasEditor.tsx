import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { LoadingSpinner } from '@/components/ui/LoadingSpinner';
import { IconCheck, IconPencil, IconX } from '@/components/ui/icons';
import { ApiError } from '@/lib/api';
import { notify } from '@/stores';
import { useCredentialEnterSave } from './credentials/useCredentialEnterSave';
import styles from './InlineAliasEditor.module.scss';

interface InlineAliasEditorProps {
  kind: 'session' | 'apiKey';
  alias: string;
  children: ReactNode;
  disabled?: boolean;
  saving?: boolean;
  onSave: (alias: string) => void | Promise<void>;
}

export function InlineAliasEditor({ kind, alias, children, disabled, saving, onSave }: InlineAliasEditorProps) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const pencil = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const editing = draft !== null;
  const pending = saving || submitting;
  const locked = disabled || pending;
  const canSave = !locked && editing && draft.trim() !== alias.trim();
  const session = kind === 'session';
  const editLabel = t(session ? 'usage_stats.session_settings_alias_edit' : 'usage_stats.api_key_settings_edit_alias');
  const placeholder = t(session ? 'usage_stats.session_settings_alias_placeholder' : 'usage_stats.api_key_settings_alias');
  const failedLabel = t(session ? 'usage_stats.session_settings_alias_save_failed' : 'usage_stats.api_key_settings_alias_save_failed');
  const cancelLabel = t(session ? 'usage_stats.session_settings_alias_cancel' : 'usage_stats.credentials_alias_cancel');
  const saveLabel = pending
    ? t(session ? 'usage_stats.session_settings_alias_saving' : 'usage_stats.credentials_alias_saving')
    : t(session ? 'usage_stats.session_settings_alias_save' : 'usage_stats.credentials_alias_save');

  useLayoutEffect(() => {
    if (editing && !locked) {
      input.current?.focus({ preventScroll: true });
      input.current?.select();
    }
    if (!editing && restoreFocus.current) {
      restoreFocus.current = false;
      pencil.current?.focus({ preventScroll: true });
    }
  }, [editing, locked]);

  const finish = () => {
    restoreFocus.current = true;
    setDraft(null);
  };
  const cancel = () => { if (!locked) finish(); };
  const save = async () => {
    if (!canSave) return;
    setSubmitting(true);
    try {
      await onSave(draft.trim());
      finish();
    } catch (error) {
      if (error instanceof ApiError && error.status === 401) return;
      notify.error(failedLabel, { key: session ? 'session-alias' : 'api-key-alias' });
    } finally {
      setSubmitting(false);
    }
  };
  const shortcuts = useCredentialEnterSave(save, cancel);

  return (
    <span className={styles.editor}>
      {editing ? <>
        <span className={styles.field}>
          <input {...shortcuts} ref={input} value={draft} disabled={locked} maxLength={session ? 50 : 128}
            placeholder={placeholder} aria-label={placeholder}
            onChange={event => setDraft(event.target.value)} />
          <button type="button" className={styles.save} onClick={() => void save()} disabled={!canSave}
            title={saveLabel} aria-label={saveLabel} aria-busy={pending}>
            {pending ? <LoadingSpinner size={13} /> : <IconCheck size={15} />}
          </button>
          <button type="button" onClick={cancel} disabled={locked} title={cancelLabel} aria-label={cancelLabel}>
            <IconX size={15} />
          </button>
        </span>
      </> : children}
      <button type="button" className={styles.pencil} hidden={editing} ref={pencil} disabled={locked}
        onClick={() => setDraft(alias)} title={editLabel} aria-label={editLabel}>
        <IconPencil size={12} />
      </button>
    </span>
  );
}
