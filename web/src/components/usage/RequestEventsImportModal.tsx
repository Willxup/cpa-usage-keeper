import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/ui/FormField'
import { IconArrowUpFromLine, IconChevronDown, IconDownload, IconFileText, IconInfo } from '@/components/ui/icons'
import { InlineNotice } from '@/components/ui/InlineNotice'
import { Modal } from '@/components/ui/Modal'
import { Select, type SelectOption } from '@/components/ui/Select'
import { ApiError, fetchCpaApiKeys, fetchUsageIdentities, importUsageEvents } from '@/lib/api'
import type { CpaApiKeyOption, UsageEventImportSkipReason, UsageEventsImportResponse, UsageIdentity } from '@/lib/types'
import styles from './RequestEventsImportModal.module.scss'

export const USAGE_EVENT_IMPORT_MAX_FILE_SIZE_BYTES = 32 * 1024 * 1024
export const USAGE_EVENT_IMPORT_TEMPLATE_FILENAME = 'usage-events-import-template.csv'

const ALLOWED_IMPORT_FILE_EXTENSION = /\.(csv|xlsx)$/i

// 列顺序与规范示例保持成对定义，确保导出模板首行与示例行字段数量严格一致。
const USAGE_EVENT_IMPORT_TEMPLATE_COLUMNS: ReadonlyArray<readonly [column: string, sample: string]> = [
  ['timestamp', '2026-01-15T08:30:00Z'],
  ['model', 'gpt-5'],
  ['input_tokens', '1200'],
  ['output_tokens', '350'],
  ['cache_read_tokens', '400'],
  ['cache_creation_tokens', '0'],
  ['reasoning_tokens', '100'],
  ['provider', 'openai'],
  ['endpoint', 'POST /v1/responses'],
  ['executor_type', ''],
  ['reasoning_effort', 'medium'],
  ['service_tier', 'auto'],
  ['effective_service_tier', 'standard'],
  ['response_service_tier', 'standard'],
  ['model_alias', ''],
  ['response_model', 'gpt-5'],
  ['failed', 'false'],
  ['status_code', '200'],
  ['stream', 'true'],
  ['generate', 'true'],
  ['latency_ms', '1450'],
  ['ttft_ms', '320'],
  ['request_id', ''],
  ['execution_id', ''],
  ['trace_id', ''],
  ['session_id', ''],
  ['parent_session_id', ''],
  ['node_kind', ''],
  ['is_fork', 'false'],
  ['is_compaction', 'false'],
  ['client_ip', ''],
  ['x_forwarded_for', ''],
  ['user_agent', ''],
]

const SKIP_REASON_KEY_MAP: Record<UsageEventImportSkipReason, string> = {
  missing_required: 'usage_stats.request_events_import_skip_reason_missing_required',
  invalid_time: 'usage_stats.request_events_import_skip_reason_invalid_time',
  future_time: 'usage_stats.request_events_import_skip_reason_future_time',
  invalid_tokens: 'usage_stats.request_events_import_skip_reason_invalid_tokens',
  invalid_field: 'usage_stats.request_events_import_skip_reason_invalid_field',
  duplicate: 'usage_stats.request_events_import_skip_reason_duplicate',
}

export function buildUsageEventImportTemplateCSV(): string {
  const headers = USAGE_EVENT_IMPORT_TEMPLATE_COLUMNS.map(([column]) => column).join(',')
  const sampleRow = USAGE_EVENT_IMPORT_TEMPLATE_COLUMNS.map(([, sample]) => sample).join(',')
  return `\uFEFF${headers}\r\n${sampleRow}\r\n`
}

export function formatImportFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  const kib = bytes / 1024
  if (kib < 1024) return `${kib >= 100 ? kib.toFixed(0) : kib.toFixed(1)} KiB`
  const mib = kib / 1024
  return `${mib >= 100 ? mib.toFixed(0) : mib.toFixed(2)} MiB`
}

function resolveIdentityDisplayName(identity: UsageIdentity): string {
  return identity.displayName?.trim() || identity.alias?.trim() || identity.name?.trim() || identity.identity.trim() || identity.id
}

function downloadTemplateFile(blob: Blob, filename: string): void {
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.URL.revokeObjectURL(url)
}

// 只展示已知错误对应的三语提示；其余错误（含内部错误、网络错误）统一提示导入失败，不暴露后端原文。
function resolveImportErrorMessage(
  error: unknown,
  t: (key: string) => string,
): string {
  if (error instanceof ApiError) {
    // 服务端超限也可能来自 XLSX 解压后过大，提示拆分文件而不是具体大小。
    if (error.code === 'file_too_large' || error.status === 413) {
      return t('usage_stats.request_events_import_error_upload_too_large')
    }
    switch (error.code) {
      case 'invalid_file':
        return t('usage_stats.request_events_import_error_invalid_file')
      case 'missing_headers':
        return t('usage_stats.request_events_import_error_missing_headers')
      case 'invalid_target':
        return t('usage_stats.request_events_import_error_invalid_target')
      case 'row_limit_exceeded':
        return t('usage_stats.request_events_import_error_row_limit_exceeded')
      case 'import_busy':
        return t('usage_stats.request_events_import_error_import_busy')
      case 'costs_busy':
        return t('usage_stats.request_events_import_error_costs_busy')
    }
  }
  return t('usage_stats.request_events_import_failed')
}

export interface RequestEventsImportModalProps {
  open: boolean
  onClose: () => void
  onImported?: (result: UsageEventsImportResponse) => void
  onAuthRequired?: () => void
}

// 请求事件导入采用单次同步上传三态（准备 -> 提交锁定 -> 结果），不引入轮询状态机。
export function RequestEventsImportModal({
  open,
  onClose,
  onImported,
  onAuthRequired,
}: RequestEventsImportModalProps) {
  const { t } = useTranslation()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const optionsControllerRef = useRef<AbortController | null>(null)
  const submitControllerRef = useRef<AbortController | null>(null)

  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [fileError, setFileError] = useState('')
  const [isDragging, setIsDragging] = useState(false)
  const [identityId, setIdentityId] = useState('')
  const [apiKeyId, setApiKeyId] = useState('')
  const [identities, setIdentities] = useState<UsageIdentity[]>([])
  const [apiKeyOptions, setApiKeyOptions] = useState<CpaApiKeyOption[]>([])
  const [optionsLoading, setOptionsLoading] = useState(false)
  const [optionsLoadFailed, setOptionsLoadFailed] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [result, setResult] = useState<UsageEventsImportResponse | null>(null)

  const clearFileInputValue = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }, [])

  const resetDraft = useCallback(() => {
    clearFileInputValue()
    setSelectedFile(null)
    setFileError('')
    setIsDragging(false)
    setIdentityId('')
    setApiKeyId('')
    setSubmitError('')
    setResult(null)
  }, [clearFileInputValue])

  // 每次打开弹窗重置上次草稿并按需拉取活跃凭证与 API 密钥选项；关闭立即中止旧请求。
  useEffect(() => {
    if (!open) {
      optionsControllerRef.current?.abort()
      optionsControllerRef.current = null
      setOptionsLoading(false)
      resetDraft()
      return
    }

    resetDraft()
    optionsControllerRef.current?.abort()
    const controller = new AbortController()
    optionsControllerRef.current = controller
    setOptionsLoading(true)
    setOptionsLoadFailed(false)

    void Promise.allSettled([
      fetchUsageIdentities(controller.signal),
      fetchCpaApiKeys(controller.signal),
    ]).then(([identitiesOutcome, apiKeysOutcome]) => {
      if (optionsControllerRef.current !== controller || controller.signal.aborted) return

      let authRequired = false
      let failed = false

      if (identitiesOutcome.status === 'fulfilled') {
        setIdentities((identitiesOutcome.value.identities ?? []).filter((item) => !item.is_deleted))
      } else {
        failed = true
        setIdentities([])
        if (identitiesOutcome.reason instanceof ApiError && identitiesOutcome.reason.status === 401) {
          authRequired = true
        }
      }

      if (apiKeysOutcome.status === 'fulfilled') {
        // 第三方（插件）身份不支持导入，默认 Key 只提供原生密钥。
        setApiKeyOptions((apiKeysOutcome.value.items ?? [])
          .filter((item) => item.sourceType !== 'plugin')
          .map((item) => ({ id: item.id, label: item.label })))
      } else {
        failed = true
        setApiKeyOptions([])
        if (apiKeysOutcome.reason instanceof ApiError && apiKeysOutcome.reason.status === 401) {
          authRequired = true
        }
      }

      if (authRequired) {
        onAuthRequired?.()
      }
      setOptionsLoadFailed(failed)
      setOptionsLoading(false)
      optionsControllerRef.current = null
    })

    return () => {
      controller.abort()
      if (optionsControllerRef.current === controller) {
        optionsControllerRef.current = null
      }
    }
  }, [onAuthRequired, open, resetDraft])

  useEffect(() => () => {
    submitControllerRef.current?.abort()
    submitControllerRef.current = null
  }, [])

  const validateImportFile = useCallback((file: File): string => {
    if (!ALLOWED_IMPORT_FILE_EXTENSION.test(file.name.trim())) {
      return t('usage_stats.request_events_import_error_unsupported_type')
    }
    if (file.size === 0) {
      return t('usage_stats.request_events_import_error_empty_file')
    }
    if (file.size > USAGE_EVENT_IMPORT_MAX_FILE_SIZE_BYTES) {
      return t('usage_stats.request_events_import_error_file_too_large')
    }
    return ''
  }, [t])

  const applySelectedFile = useCallback((file: File) => {
    setSelectedFile(file)
    setFileError(validateImportFile(file))
    setSubmitError('')
  }, [validateImportFile])

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0] ?? null
    // 选完文件后立即清空原生 input.value，确保移除后再次选择同名文件仍触发 onChange。
    event.target.value = ''
    if (!file || submitting) return
    applySelectedFile(file)
  }

  const handleOpenFilePicker = () => {
    if (submitting) return
    clearFileInputValue()
    fileInputRef.current?.click()
  }

  const handleRemoveFile = () => {
    if (submitting) return
    clearFileInputValue()
    setSelectedFile(null)
    setFileError('')
    setSubmitError('')
  }

  const handleDragOver = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    if (submitting) return
    if (!isDragging) setIsDragging(true)
  }

  const handleDragLeave = (event: DragEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragging(false)
    }
  }

  const handleDrop = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setIsDragging(false)
    if (submitting) return
    const file = event.dataTransfer?.files?.[0] ?? null
    if (!file) return
    clearFileInputValue()
    applySelectedFile(file)
  }

  const handleDownloadTemplate = () => {
    const blob = new Blob([buildUsageEventImportTemplateCSV()], { type: 'text/csv;charset=utf-8' })
    downloadTemplateFile(blob, USAGE_EVENT_IMPORT_TEMPLATE_FILENAME)
  }

  const handleClose = useCallback(() => {
    if (submitting) return
    optionsControllerRef.current?.abort()
    optionsControllerRef.current = null
    onClose()
  }, [onClose, submitting])

  const handleSubmit = async () => {
    if (submitting || !selectedFile || fileError) return
    submitControllerRef.current?.abort()
    const controller = new AbortController()
    submitControllerRef.current = controller
    setSubmitting(true)
    setSubmitError('')
    try {
      const response = await importUsageEvents({
        file: selectedFile,
        identityId,
        apiKeyId,
      }, controller.signal)
      if (controller.signal.aborted) return
      setResult(response)
      onImported?.(response)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.()
      }
      setSubmitError(resolveImportErrorMessage(error, t))
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null
      }
      setSubmitting(false)
    }
  }

  const identitySelectOptions = useMemo<SelectOption[]>(() => {
    if (optionsLoading) return []
    const oauthLabel = t('usage_stats.request_events_import_auth_type_oauth')
    const apiKeyLabel = t('usage_stats.request_events_import_auth_type_api_key')
    return identities.map((identity) => {
      const displayName = resolveIdentityDisplayName(identity)
      const authLabel = identity.auth_type === 1 ? oauthLabel : apiKeyLabel
      return {
        value: identity.id,
        label: `${displayName} (${authLabel})`,
      }
    })
  }, [identities, optionsLoading, t])

  const apiKeySelectOptions = useMemo<SelectOption[]>(() => {
    if (optionsLoading) return []
    return apiKeyOptions.map((option) => ({
      value: option.id,
      label: option.label,
    }))
  }, [apiKeyOptions, optionsLoading])

  const getSkipReasonLabel = (reason: string): string => {
    const key = SKIP_REASON_KEY_MAP[reason as UsageEventImportSkipReason]
    return key ? t(key) : reason
  }

  const canSubmit = Boolean(selectedFile && !fileError && identityId && apiKeyId && !submitting)

  return (
    <Modal
      open={open}
      width={560}
      title={t('usage_stats.request_events_import_title')}
      bodyPadding="flush"
      bodyClassName={styles.modalBody}
      footerClassName={styles.modalFooter}
      closeDisabled={submitting}
      hideCloseButton={submitting}
      onClose={handleClose}
      footer={
        result ? (
          <div className={styles.footer}>
            <Button
              type="button"
              variant="secondary"
              appearance="action"
              className={styles.footerButton}
              data-import-another="true"
              onClick={resetDraft}
            >
              {t('usage_stats.request_events_import_another')}
            </Button>
            <Button
              type="button"
              appearance="action"
              className={styles.footerButton}
              data-import-close="true"
              onClick={handleClose}
            >
              {t('usage_stats.request_events_import_done')}
            </Button>
          </div>
        ) : (
          <div className={styles.footer}>
            <Button
              type="button"
              variant="secondary"
              appearance="action"
              className={styles.footerButton}
              data-import-cancel="true"
              disabled={submitting}
              onClick={handleClose}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              appearance="action"
              className={styles.footerButton}
              data-import-submit="true"
              disabled={!canSubmit}
              loading={submitting}
              onClick={() => void handleSubmit()}
            >
              {submitting
                ? t('usage_stats.request_events_import_submitting')
                : t('usage_stats.request_events_import_confirm')}
            </Button>
          </div>
        )
      }
    >
      <div className={styles.body}>
        {result ? (
          <>
            <InlineNotice
              variant={result.incomplete ? 'warning' : result.imported_count > 0 ? 'success' : 'info'}
              role="status"
              data-import-result-summary="true"
              data-import-incomplete={result.incomplete || undefined}
            >
              {t(result.incomplete
                ? 'usage_stats.request_events_import_result_incomplete'
                : 'usage_stats.request_events_import_result_summary')}
            </InlineNotice>

            <dl className={styles.resultMetrics}>
              <div className={styles.resultMetric}>
                <dt>{t('usage_stats.request_events_import_metric_total')}</dt>
                <dd>{result.total_rows}</dd>
              </div>
              <div className={styles.resultMetric}>
                <dt>{t('usage_stats.request_events_import_metric_imported')}</dt>
                <dd className={result.imported_count > 0 ? styles.resultMetricImported : undefined}>{result.imported_count}</dd>
              </div>
              <div className={styles.resultMetric}>
                <dt>{t('usage_stats.request_events_import_metric_skipped')}</dt>
                <dd>{result.skipped_count}</dd>
              </div>
            </dl>

            {/* 跳过的行默认折叠，按文件行号列出原因；超出列出上限的部分只提示数量。 */}
            {result.skipped_rows.length > 0 ? (
              <details className={styles.skippedRows} data-import-skipped-rows="true">
                <summary>
                  {t('usage_stats.request_events_import_skipped_rows_title')}
                  <IconChevronDown size={16} aria-hidden="true" />
                </summary>
                <ul className={styles.skippedRowList}>
                  {result.skipped_rows.map((item) => (
                    <li key={item.row} className={styles.skippedRow}>
                      <span className={styles.skippedRowNumber}>
                        {t('usage_stats.request_events_import_skipped_row_number', { row: item.row })}
                      </span>
                      <span>{getSkipReasonLabel(item.reason)}</span>
                    </li>
                  ))}
                </ul>
                {result.skipped_count > result.skipped_rows.length ? (
                  <p className={styles.skippedRowsMore}>
                    {t('usage_stats.request_events_import_skipped_rows_more', { count: result.skipped_count - result.skipped_rows.length })}
                  </p>
                ) : null}
              </details>
            ) : null}

            {result.imported_count > 0 ? (
              <p className={styles.syncNotice} data-import-sync-notice="true">
                <IconInfo size={16} aria-hidden="true" />
                <span>{t('usage_stats.request_events_import_sync_notice')}</span>
              </p>
            ) : null}
          </>
        ) : (
          <>
            <div className={styles.introHeader}>
              <p className={styles.intro}>{t('usage_stats.request_events_import_intro')}</p>
              <div className={styles.templateActions}>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  appearance="action"
                  className={styles.templateButton}
                  data-import-template-download="true"
                  disabled={submitting}
                  onClick={handleDownloadTemplate}
                >
                  <IconDownload size={12} aria-hidden="true" />
                  <span>{t('usage_stats.request_events_import_download_template')}</span>
                </Button>
              </div>
            </div>

            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx"
              className={styles.fileInput}
              tabIndex={-1}
              aria-hidden="true"
              aria-label={t('usage_stats.request_events_import_file_input_label')}
              data-import-file-input="true"
              disabled={submitting}
              onChange={handleFileInputChange}
            />

            {selectedFile ? (
              <div
                className={styles.selectedFileCard}
                data-import-selected-file="true"
                data-invalid={Boolean(fileError) || undefined}
                data-dragging={isDragging || undefined}
                onDragEnter={handleDragOver}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <div className={styles.selectedFileMeta}>
                  <span className={styles.selectedFileIcon} aria-hidden="true">
                    <IconFileText size={16} />
                  </span>
                  <div className={styles.selectedFileText}>
                    <span className={styles.selectedFileName} title={selectedFile.name}>
                      {selectedFile.name}
                    </span>
                    <span className={styles.selectedFileSize}>
                      {formatImportFileSize(selectedFile.size)}
                    </span>
                  </div>
                </div>
                <div className={styles.selectedFileActions}>
                  <Button
                    type="button"
                    variant="secondary"
                    size="xs"
                    appearance="action"
                    className={styles.fileActionButton}
                    data-import-file-reselect="true"
                    disabled={submitting}
                    onClick={handleOpenFilePicker}
                  >
                    {t('usage_stats.request_events_import_reselect')}
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className={styles.fileActionButton}
                    data-import-file-remove="true"
                    disabled={submitting}
                    onClick={handleRemoveFile}
                  >
                    {t('usage_stats.request_events_import_remove')}
                  </Button>
                </div>
              </div>
            ) : (
              <button
                type="button"
                className={styles.dropzone}
                data-import-dropzone="true"
                data-dragging={isDragging || undefined}
                disabled={submitting}
                onClick={handleOpenFilePicker}
                onDragEnter={handleDragOver}
                onDragOver={handleDragOver}
                onDragLeave={handleDragLeave}
                onDrop={handleDrop}
              >
                <span className={styles.dropzoneIcon} aria-hidden="true">
                  <IconArrowUpFromLine size={16} />
                </span>
                <span className={styles.dropzoneTitle}>{t('usage_stats.request_events_import_dropzone_title')}</span>
                <span className={styles.dropzoneHint}>{t('usage_stats.request_events_import_dropzone_hint')}</span>
              </button>
            )}

            {fileError ? (
              <InlineNotice variant="danger" role="alert" className={styles.notice} data-import-file-error="true">
                {fileError}
              </InlineNotice>
            ) : null}

            <div className={styles.fields}>
              <FormField
                as="div"
                label={t('usage_stats.request_events_import_identity_label')}
                labelClassName={styles.fieldLabel}
              >
                <Select
                  value={optionsLoading ? '' : identityId}
                  options={identitySelectOptions}
                  placeholder={optionsLoading ? t('common.loading') : t('usage_stats.request_events_import_identity_placeholder')}
                  disabled={submitting || optionsLoading}
                  dataAttributes={{ 'data-import-identity': true }}
                  search={{
                    placeholder: optionsLoading
                      ? t('common.loading')
                      : t('usage_stats.request_events_import_identity_placeholder'),
                    noResultsText: t('usage_stats.request_events_import_identity_empty'),
                  }}
                  onChange={setIdentityId}
                />
              </FormField>

              <FormField
                as="div"
                label={t('usage_stats.request_events_import_api_key_label')}
                labelClassName={styles.fieldLabel}
              >
                <Select
                  value={optionsLoading ? '' : apiKeyId}
                  options={apiKeySelectOptions}
                  placeholder={optionsLoading ? t('common.loading') : t('usage_stats.request_events_import_api_key_placeholder')}
                  disabled={submitting || optionsLoading}
                  dataAttributes={{ 'data-import-api-key': true }}
                  search={{
                    placeholder: optionsLoading
                      ? t('common.loading')
                      : t('usage_stats.request_events_import_api_key_placeholder'),
                    noResultsText: t('usage_stats.request_events_import_api_key_empty'),
                  }}
                  onChange={setApiKeyId}
                />
              </FormField>
            </div>

            {optionsLoadFailed ? (
              <InlineNotice variant="warning" role="status" className={styles.notice}>
                {t('usage_stats.request_events_import_options_load_failed')}
              </InlineNotice>
            ) : null}

            {submitting ? (
              <InlineNotice variant="info" role="status" className={styles.notice} data-import-submitting-notice="true">
                <span className={styles.syncNoticeContent}>
                  <IconInfo size={16} aria-hidden="true" />
                  <span>{t('usage_stats.request_events_import_submitting_hint')}</span>
                </span>
              </InlineNotice>
            ) : null}

            {submitError ? (
              <InlineNotice variant="danger" role="alert" className={styles.notice} data-import-submit-error="true">
                {submitError}
              </InlineNotice>
            ) : null}
          </>
        )}
      </div>
    </Modal>
  )
}
