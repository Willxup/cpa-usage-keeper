import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent, type DragEvent } from 'react'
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
// 小文件导入通常在数十毫秒内返回，延迟展示提交提示避免弹窗先撑高一帧再骤缩。
export const USAGE_EVENT_IMPORT_SUBMITTING_NOTICE_DELAY_MS = 220
// 仅在候选项较多时展示弹层内搜索框，避免只有几条凭证或密钥时出现多余输入区。
export const USAGE_EVENT_IMPORT_SEARCH_THRESHOLD = 8

type ModalStepDirection = 'none' | 'forward' | 'backward'

const HEIGHT_TRANSITION_MS = 280
const HEIGHT_TRANSITION_EASING = 'cubic-bezier(0.22, 1, 0.36, 1)'

const ALLOWED_IMPORT_FILE_EXTENSION = /\.(csv|xlsx)$/i

// 列顺序与规范示例保持成对定义，确保导出模板首行与示例行字段数量严格一致。
const USAGE_EVENT_IMPORT_TEMPLATE_COLUMNS: ReadonlyArray<readonly [column: string, sample: string]> = [
  ['timestamp', '2026-01-15T08:30:00Z'],
  ['model', 'gpt-5'],
  ['input_tokens', '1200'],
  ['output_tokens', '350'],
  ['cache_read_tokens', '400'],
  ['cache_creation_tokens', '0'],
  ['cache_creation_short_tokens', ''],
  ['cache_creation_long_tokens', ''],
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

function buildUsageEventImportTemplateCSV(): string {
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
  const skippedRowsPanelId = useId()
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const innerRef = useRef<HTMLDivElement | null>(null)
  const prevHeightRef = useRef(0)
  const wasOpenRef = useRef(false)
  const prevHasSelectedFileRef = useRef(false)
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
  const [showSubmittingNotice, setShowSubmittingNotice] = useState(false)
  const [submitError, setSubmitError] = useState('')
  const [result, setResult] = useState<UsageEventsImportResponse | null>(null)
  const [stepDirection, setStepDirection] = useState<ModalStepDirection>('none')
  const [skippedRowsOpen, setSkippedRowsOpen] = useState(false)

  const clearViewportHeight = useCallback(() => {
    const viewport = viewportRef.current
    if (!viewport) return
    viewport.style.height = ''
    viewport.style.transition = ''
    viewport.style.overflow = ''
  }, [])

  const captureViewportHeight = useCallback(() => {
    prevHeightRef.current = viewportRef.current?.getBoundingClientRect().height ?? 0
  }, [])

  const clearFileInputValue = useCallback(() => {
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }, [])

  const resetDraft = useCallback((options?: { preserveTarget?: boolean }) => {
    clearFileInputValue()
    setSelectedFile(null)
    setFileError('')
    setIsDragging(false)
    if (!options?.preserveTarget) {
      setIdentityId('')
      setApiKeyId('')
    }
    setSubmitError('')
    setResult(null)
    setSkippedRowsOpen(false)
  }, [clearFileInputValue])

  // 每次打开弹窗重置上次草稿并按需拉取活跃凭证与 API 密钥选项；关闭立即中止旧请求。
  useEffect(() => {
    if (!open) {
      optionsControllerRef.current?.abort()
      optionsControllerRef.current = null
      prevHeightRef.current = 0
      setStepDirection('none')
      setShowSubmittingNotice(false)
      setOptionsLoading(false)
      resetDraft()
      return
    }

    prevHeightRef.current = 0
    setStepDirection('none')
    setShowSubmittingNotice(false)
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
        const activeIdentities = (identitiesOutcome.value.identities ?? []).filter((item) => !item.is_deleted)
        setIdentities(activeIdentities)
        if (activeIdentities.length === 1) {
          setIdentityId((current) => current || activeIdentities[0].id)
        }
      } else {
        failed = true
        setIdentities([])
        if (identitiesOutcome.reason instanceof ApiError && identitiesOutcome.reason.status === 401) {
          authRequired = true
        }
      }

      if (apiKeysOutcome.status === 'fulfilled') {
        // 第三方（插件）身份不支持导入，默认 Key 只提供原生密钥。
        const nativeKeys = (apiKeysOutcome.value.items ?? [])
          .filter((item) => item.sourceType !== 'plugin')
          .map((item) => ({ id: item.id, label: item.label }))
        setApiKeyOptions(nativeKeys)
        if (nativeKeys.length === 1) {
          setApiKeyId((current) => current || nativeKeys[0].id)
        }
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
      if (failed) {
        captureViewportHeight()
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
  }, [captureViewportHeight, onAuthRequired, open, resetDraft])

  useEffect(() => {
    if (!submitting) {
      setShowSubmittingNotice(false)
      return
    }
    const timer = window.setTimeout(() => {
      captureViewportHeight()
      setShowSubmittingNotice(true)
    }, USAGE_EVENT_IMPORT_SUBMITTING_NOTICE_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [captureViewportHeight, submitting])

  useEffect(() => () => {
    submitControllerRef.current?.abort()
    submitControllerRef.current = null
  }, [])

  const viewKey = result ? 'result' : 'form'

  // 视图切换、文件卡片替换或提示显隐时，用 FLIP 高度补间平滑过渡视口高度，避免弹窗生硬弹跳。
  useLayoutEffect(() => {
    if (!open) return
    const viewport = viewportRef.current
    const nextHeight = innerRef.current?.offsetHeight ?? 0
    const prevHeight = prevHeightRef.current
    prevHeightRef.current = 0

    const prefersReducedMotion = typeof window !== 'undefined'
      && typeof window.matchMedia === 'function'
      && window.matchMedia('(prefers-reduced-motion: reduce)').matches

    if (
      prefersReducedMotion
      || !viewport
      || prevHeight <= 0
      || nextHeight <= 0
      || Math.abs(prevHeight - nextHeight) <= 1
    ) {
      clearViewportHeight()
      return
    }

    viewport.style.overflow = 'hidden'
    viewport.style.transition = 'none'
    viewport.style.height = `${prevHeight}px`
    void viewport.offsetHeight
    viewport.style.transition = `height ${HEIGHT_TRANSITION_MS}ms ${HEIGHT_TRANSITION_EASING}`
    viewport.style.height = `${nextHeight}px`

    const onTransitionEnd = (event: TransitionEvent) => {
      if (event.target === viewport && event.propertyName === 'height') {
        clearViewportHeight()
      }
    }
    viewport.addEventListener('transitionend', onTransitionEnd)
    const fallbackTimer = window.setTimeout(clearViewportHeight, HEIGHT_TRANSITION_MS + 60)

    return () => {
      viewport.removeEventListener('transitionend', onTransitionEnd)
      window.clearTimeout(fallbackTimer)
      clearViewportHeight()
    }
  }, [clearViewportHeight, fileError, open, optionsLoadFailed, selectedFile, showSubmittingNotice, submitError, viewKey])

  // 准备态与结果态互切会卸载当前按钮；若焦点落回 body，与 Modal 打开时一致归位到弹窗内第一个可用按钮（通常是右上角关闭按钮）。
  useLayoutEffect(() => {
    if (!open) {
      wasOpenRef.current = false
      return
    }
    if (!wasOpenRef.current) {
      wasOpenRef.current = true
      return
    }
    const modalBody = viewportRef.current?.closest<HTMLElement>('.modal-body')
    if (modalBody && modalBody.scrollTop > 0) {
      modalBody.scrollTop = 0
    }
    const dialog = viewportRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog || dialog.contains(document.activeElement)) return
    const target = dialog.querySelector<HTMLElement>('button:not(:disabled)')
    ;(target ?? dialog).focus()
  }, [open, viewKey])

  const hasSelectedFile = selectedFile !== null
  // 表单态内选文件或移除文件会卸载原按钮；若焦点落回 body，归位到替换后的文件操作按钮，避免 Tab 逃逸弹窗。
  useLayoutEffect(() => {
    if (!open || viewKey !== 'form') {
      prevHasSelectedFileRef.current = hasSelectedFile
      return
    }
    const previous = prevHasSelectedFileRef.current
    prevHasSelectedFileRef.current = hasSelectedFile
    if (previous === hasSelectedFile) return
    const dialog = viewportRef.current?.closest<HTMLElement>('[role="dialog"]')
    if (!dialog || dialog.contains(document.activeElement)) return
    const selector = hasSelectedFile
      ? '[data-import-file-reselect]:not(:disabled)'
      : '[data-import-dropzone]:not(:disabled)'
    const target = dialog.querySelector<HTMLElement>(selector)
    ;(target ?? dialog).focus({ preventScroll: true })
  }, [hasSelectedFile, open, viewKey])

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
    captureViewportHeight()
    setSelectedFile(file)
    setFileError(validateImportFile(file))
    setSubmitError('')
  }, [captureViewportHeight, validateImportFile])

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
    captureViewportHeight()
    clearFileInputValue()
    setSelectedFile(null)
    setFileError('')
    setSubmitError('')
  }

  const handleImportAnother = () => {
    captureViewportHeight()
    setStepDirection('backward')
    // 连续导入多份文件时保留上次选中的凭证与 API 密钥，减少重复选择。
    resetDraft({ preserveTarget: true })
  }

  const handleToggleSkippedRows = () => {
    // 展开明细走 CSS grid-template-rows 过渡；若步骤高度补间尚未结束，先释放高度锁避免裁切。
    prevHeightRef.current = 0
    clearViewportHeight()
    setSkippedRowsOpen((current) => !current)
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
    if (submitError) {
      captureViewportHeight()
    }
    setSubmitError('')
    try {
      const response = await importUsageEvents({
        file: selectedFile,
        identityId,
        apiKeyId,
      }, controller.signal)
      if (controller.signal.aborted) return
      captureViewportHeight()
      setStepDirection('forward')
      setSkippedRowsOpen(false)
      setResult(response)
      onImported?.(response)
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && error.status === 401) {
        onAuthRequired?.()
      }
      captureViewportHeight()
      setSubmitError(resolveImportErrorMessage(error, t))
    } finally {
      if (submitControllerRef.current === controller) {
        submitControllerRef.current = null
      }
      // 与结果/错误状态在同一批提交内关闭慢上传提示，避免 useEffect 二次渲染提前中止高度补间。
      setShowSubmittingNotice(false)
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
          <div key="result" className={styles.footer} data-direction={stepDirection}>
            <Button
              type="button"
              variant="secondary"
              appearance="action"
              className={styles.footerButton}
              data-import-another="true"
              onClick={handleImportAnother}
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
          <div key="form" className={styles.footer} data-direction={stepDirection}>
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
      <div ref={viewportRef} className={styles.viewport} data-import-viewport="true">
        <div ref={innerRef} className={styles.body}>
          <div key={viewKey} className={styles.stepPanel} data-direction={stepDirection}>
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

                {/* 跳过的行默认折叠，使用受控 grid-template-rows 过渡避免原生 details 展开/收起时整框弹跳。 */}
                {result.skipped_rows.length > 0 ? (
                  <div
                    className={`${styles.skippedRows} ${skippedRowsOpen ? styles.skippedRowsOpen : ''}`.trim()}
                    data-import-skipped-rows="true"
                    data-open={skippedRowsOpen || undefined}
                  >
                    <button
                      type="button"
                      className={styles.skippedRowsTrigger}
                      aria-expanded={skippedRowsOpen}
                      aria-controls={skippedRowsPanelId}
                      data-import-skipped-rows-trigger="true"
                      onClick={handleToggleSkippedRows}
                    >
                      <span>{t('usage_stats.request_events_import_skipped_rows_title')}</span>
                      <IconChevronDown size={16} aria-hidden="true" />
                    </button>
                    <div
                      id={skippedRowsPanelId}
                      className={styles.skippedRowsPanel}
                      aria-hidden={!skippedRowsOpen}
                    >
                      <div className={styles.skippedRowsPanelInner}>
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
                      </div>
                    </div>
                  </div>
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
              <InlineNotice variant="danger" role="alert" className={`${styles.notice} ${styles.noticeEnter}`} data-import-file-error="true">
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
                  size="lg"
                  value={optionsLoading ? '' : identityId}
                  options={identitySelectOptions}
                  placeholder={optionsLoading ? t('common.loading') : t('usage_stats.request_events_import_identity_placeholder')}
                  emptyText={t('usage_stats.request_events_import_identity_empty')}
                  disabled={submitting || optionsLoading}
                  dataAttributes={{ 'data-import-identity': true }}
                  search={identitySelectOptions.length > USAGE_EVENT_IMPORT_SEARCH_THRESHOLD ? {
                    placeholder: t('usage_stats.request_events_import_identity_search'),
                    noResultsText: t('usage_stats.request_events_import_identity_empty'),
                  } : undefined}
                  onChange={setIdentityId}
                />
              </FormField>

              <FormField
                as="div"
                label={t('usage_stats.request_events_import_api_key_label')}
                labelClassName={styles.fieldLabel}
              >
                <Select
                  size="lg"
                  value={optionsLoading ? '' : apiKeyId}
                  options={apiKeySelectOptions}
                  placeholder={optionsLoading ? t('common.loading') : t('usage_stats.request_events_import_api_key_placeholder')}
                  emptyText={t('usage_stats.request_events_import_api_key_empty')}
                  disabled={submitting || optionsLoading}
                  dataAttributes={{ 'data-import-api-key': true }}
                  search={apiKeySelectOptions.length > USAGE_EVENT_IMPORT_SEARCH_THRESHOLD ? {
                    placeholder: t('usage_stats.request_events_import_api_key_search'),
                    noResultsText: t('usage_stats.request_events_import_api_key_empty'),
                  } : undefined}
                  onChange={setApiKeyId}
                />
              </FormField>
            </div>

            {optionsLoadFailed ? (
              <InlineNotice variant="warning" role="status" className={`${styles.notice} ${styles.noticeEnter}`}>
                {t('usage_stats.request_events_import_options_load_failed')}
              </InlineNotice>
            ) : null}

            {showSubmittingNotice ? (
              <InlineNotice variant="info" role="status" className={`${styles.notice} ${styles.noticeEnter}`} data-import-submitting-notice="true">
                <span className={styles.syncNoticeContent}>
                  <IconInfo size={16} aria-hidden="true" />
                  <span>{t('usage_stats.request_events_import_submitting_hint')}</span>
                </span>
              </InlineNotice>
            ) : null}

            {submitError ? (
              <InlineNotice variant="danger" role="alert" className={`${styles.notice} ${styles.noticeEnter}`} data-import-submit-error="true">
                {submitError}
              </InlineNotice>
            ) : null}
          </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  )
}
