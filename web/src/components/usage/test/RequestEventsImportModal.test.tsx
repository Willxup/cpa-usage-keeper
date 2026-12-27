// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
import { useNotificationStore } from '@/stores/useNotificationStore'
import { ApiError } from '@/lib/api'
import type { CpaApiKeyDisplayItem, UsageEventsImportResponse, UsageIdentity } from '@/lib/types'

const api = vi.hoisted(() => ({
  fetchUsageIdentities: vi.fn(),
  fetchCpaApiKeys: vi.fn(),
  importUsageEvents: vi.fn(),
}))

vi.mock('@/lib/api', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  ...api,
}))

import {
  RequestEventsImportModal,
  USAGE_EVENT_IMPORT_MAX_FILE_SIZE_BYTES,
  USAGE_EVENT_IMPORT_SEARCH_THRESHOLD,
  USAGE_EVENT_IMPORT_SUBMITTING_NOTICE_DELAY_MS,
  USAGE_EVENT_IMPORT_TEMPLATE_FILENAME,
} from '../RequestEventsImportModal'

const buildIdentity = (overrides: Partial<UsageIdentity>): UsageIdentity => ({
  id: '1',
  name: 'raw-name',
  displayName: 'Alpha OAuth',
  auth_type: 1,
  auth_type_name: 'OAuth',
  identity: 'alpha-auth',
  type: 'codex',
  provider: 'codex',
  prefix: '',
  disabled: false,
  total_requests: 0,
  success_count: 0,
  failure_count: 0,
  input_tokens: 0,
  output_tokens: 0,
  reasoning_tokens: 0,
  cache_read_tokens: 0,
  total_tokens: 0,
  last_aggregated_usage_event_id: '0',
  is_deleted: false,
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
  ...overrides,
})

const identitiesFixture: UsageIdentity[] = [
  buildIdentity({ id: '10', displayName: 'Codex Team', auth_type: 1, identity: 'codex-10' }),
  buildIdentity({ id: '20', displayName: 'Claude Gateway', auth_type: 2, identity: 'sk-***20' }),
  buildIdentity({ id: '30', displayName: 'Deleted Identity', auth_type: 1, identity: 'deleted-30', is_deleted: true }),
]

const buildApiKey = (id: string, label: string, sourceType: CpaApiKeyDisplayItem['sourceType'] = 'native'): CpaApiKeyDisplayItem => ({
  id,
  label,
  sourceType,
  accessProvider: sourceType === 'plugin' ? 'plugin:example' : '',
  keyAlias: '',
  displayKey: label,
  lastSyncedAt: null,
})

const apiKeysFixture: CpaApiKeyDisplayItem[] = [
  buildApiKey('101', 'Production Key'),
  buildApiKey('202', 'Staging Key'),
  buildApiKey('303', '第三方身份 #303', 'plugin'),
]

function selectInputFile(input: HTMLInputElement, file: File): void {
  Object.defineProperty(input, 'files', {
    configurable: true,
    value: [file],
  })
  input.dispatchEvent(new Event('change', { bubbles: true }))
}

function setInputValue(input: HTMLInputElement, value: string): void {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')
  descriptor?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

describe('RequestEventsImportModal', () => {
  let container: HTMLDivElement
  let root: Root
  let onClose: ReturnType<typeof vi.fn<() => void>>
  let onImported: ReturnType<typeof vi.fn<(result: UsageEventsImportResponse) => void>>
  let onAuthRequired: ReturnType<typeof vi.fn<() => void>>

  const toasts = () => useNotificationStore.getState().toasts
  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('zh')
    onClose = vi.fn()
    onImported = vi.fn()
    onAuthRequired = vi.fn()
    api.fetchUsageIdentities.mockReset().mockResolvedValue({ identities: identitiesFixture })
    api.fetchCpaApiKeys.mockReset().mockResolvedValue({ items: apiKeysFixture })
    useNotificationStore.getState().clear()
    api.importUsageEvents.mockReset()
    vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined)
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
  })

  afterEach(async () => {
    await act(async () => root.unmount())
    container.remove()
    vi.restoreAllMocks()
  })

  const renderModal = async (open = true) => {
    await act(async () => {
      root.render(
        <RequestEventsImportModal
          open={open}
          onClose={onClose}
          onImported={onImported}
          onAuthRequired={onAuthRequired}
        />,
      )
      await Promise.resolve()
    })
  }

  // 导入必须选择凭证与 API 密钥，按可见文本选择对应选项。
  const selectOption = async (selector: string, label: string) => {
    await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click())
    const option = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((node) => node.textContent === label)!
    await act(async () => option.click())
  }
  const selectTarget = async () => {
    await selectOption('[data-import-identity]', 'Codex Team (OAuth)')
    await selectOption('[data-import-api-key]', 'Production Key')
  }

  it('retries failed options at the top without losing the selected file', async () => {
    api.fetchCpaApiKeys.mockRejectedValueOnce(new Error('offline'))
    await renderModal()
    const file = new File(['row'], 'events.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    expect(toasts()).toMatchObject([{ kind: 'warning', action: { label: '重试' } }])
    await act(async () => toasts()[0].action!.onClick())
    expect(api.fetchCpaApiKeys).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-import-selected-file]')?.textContent).toContain('events.csv')
    expect(toasts()).toHaveLength(0)
    expect(api.importUsageEvents).not.toHaveBeenCalled()
  })

  it('validates file extension, empty size and 32 MiB limit, and allows re-selecting the same filename after removal', async () => {
    await renderModal()
    const fileInput = document.querySelector<HTMLInputElement>('[data-import-file-input]')!
    const submitButton = () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!

    expect(fileInput.tabIndex).toBe(-1)
    expect(fileInput.getAttribute('aria-hidden')).toBe('true')
    expect(submitButton().disabled).toBe(true)

    // 不支持的扩展名被拦截并禁用确认按钮。
    await act(async () => selectInputFile(fileInput, new File(['hello'], 'notes.txt', { type: 'text/plain' })))
    expect(toasts()[0]?.message).toContain('CSV')
    expect(submitButton().disabled).toBe(true)

    // 用户手动关闭后再次选择同类型的不支持文件，也应重新告知原因。
    useNotificationStore.getState().dismiss(toasts()[0].id)
    await act(async () => selectInputFile(fileInput, new File(['more'], 'other.txt', { type: 'text/plain' })))
    expect(toasts()[0]?.message).toContain('CSV')

    // 空文件被拦截。
    await act(async () => selectInputFile(fileInput, new File([], 'empty.csv', { type: 'text/csv' })))
    expect(toasts()[0]?.message).toContain('文件是空的')
    expect(submitButton().disabled).toBe(true)

    // 超过 32 MiB 被拦截。
    const oversized = new File(['x'], 'huge.xlsx')
    Object.defineProperty(oversized, 'size', { value: USAGE_EVENT_IMPORT_MAX_FILE_SIZE_BYTES + 1 })
    await act(async () => selectInputFile(fileInput, oversized))
    expect(toasts()[0]?.message).toContain('32 MB')
    expect(submitButton().disabled).toBe(true)

    // 合法 CSV 通过校验并展示文件名与大小；凭证与 API 密钥都选好后才可提交。
    const validFile = new File(['timestamp,model,input_tokens,output_tokens\n'], 'events.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(fileInput, validFile))
    expect(fileInput.value).toBe('')
    expect(document.querySelector('[data-import-file-error]')).toBeNull()
    expect(toasts()).toHaveLength(0)
    expect(document.querySelector('[data-import-selected-file]')?.textContent).toContain('events.csv')
    expect(submitButton().disabled).toBe(true)
    await selectOption('[data-import-identity]', 'Codex Team (OAuth)')
    expect(submitButton().disabled).toBe(true)
    await selectOption('[data-import-api-key]', 'Production Key')
    expect(submitButton().disabled).toBe(false)

    // 移除后重新选择同名文件仍正常触发 onChange 并恢复可用，且卸载原按钮时焦点始终留在弹窗内。
    const removeButton = document.querySelector<HTMLButtonElement>('[data-import-file-remove]')!
    removeButton.focus()
    await act(async () => removeButton.click())
    expect(fileInput.value).toBe('')
    const dropzone = document.querySelector<HTMLButtonElement>('[data-import-dropzone]')!
    expect(dropzone).not.toBeNull()
    expect(document.activeElement).toBe(dropzone)
    expect(submitButton().disabled).toBe(true)

    await act(async () => selectInputFile(fileInput, validFile))
    expect(document.querySelector('[data-import-selected-file]')?.textContent).toContain('events.csv')
    expect(document.activeElement).toBe(document.querySelector('[data-import-file-reselect]'))
    expect(submitButton().disabled).toBe(false)
  })

  it('downloads a UTF-8 BOM CSV template containing all expected headers and one sample row', async () => {
    const createObjectURL = vi.spyOn(window.URL, 'createObjectURL').mockReturnValue('blob:template-url')
    const revokeObjectURL = vi.spyOn(window.URL, 'revokeObjectURL').mockImplementation(() => undefined)
    let downloadedName = ''
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloadedName = this.download
    })

    await renderModal()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-template-download]')!.click())

    expect(createObjectURL).toHaveBeenCalledTimes(1)
    expect(clickSpy).toHaveBeenCalledTimes(1)
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:template-url')
    expect(downloadedName).toBe(USAGE_EVENT_IMPORT_TEMPLATE_FILENAME)

    const [blob] = createObjectURL.mock.calls[0]
    const csv = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await (blob as Blob).arrayBuffer())
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).trim().split(/\r?\n/)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      'timestamp,model,input_tokens,output_tokens,cache_read_tokens,cache_creation_tokens,cache_creation_short_tokens,cache_creation_long_tokens,reasoning_tokens,provider,endpoint,executor_type,reasoning_effort,service_tier,effective_service_tier,response_service_tier,model_alias,response_model,failed,status_code,stream,generate,latency_ms,ttft_ms,request_id,execution_id,trace_id,session_id,parent_session_id,node_kind,is_fork,is_compaction,client_ip,x_forwarded_for,user_agent',
    )
    const sample = lines[1].split(',')
    expect(sample).toHaveLength(lines[0].split(',').length)
    expect(sample.slice(5, 8)).toEqual(['0', '', ''])
  })

  it('requires a credential and API key, lists active credentials and native keys only, and submits selected IDs', async () => {
    api.importUsageEvents.mockResolvedValueOnce({
      total_rows: 1,
      imported_count: 1,
      skipped_count: 0,
      skipped_rows: [],
    })

    await renderModal()
    expect(api.fetchUsageIdentities).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(api.fetchCpaApiKeys).toHaveBeenCalledWith(expect.any(AbortSignal))
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('记录会归到所选的凭证和 API 密钥下')

    const identityTrigger = document.querySelector<HTMLButtonElement>('[data-import-identity]')!
    expect(identityTrigger.tagName).toBe('BUTTON')
    expect(identityTrigger.textContent).toBe('请选择凭证')
    expect(identityTrigger.closest('label')).toBeNull()
    await act(async () => identityTrigger.click())
    // 选项不超过阈值时不展示多余搜索框，且可再次点击收起。
    expect(document.querySelector('input[role="combobox"]')).toBeNull()
    const allIdentityOptions = Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)
    expect(allIdentityOptions).toEqual([
      'Codex Team (OAuth)',
      'Claude Gateway (API Key)',
    ])
    await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1].click())
    expect(identityTrigger.textContent).toBe('Claude Gateway (API Key)')
    // 收起态按钮通过 aria-labelledby 同时关联字段标题与当前值文本，便于读屏确认已选目标。
    const identityLabelTexts = (identityTrigger.getAttribute('aria-labelledby') ?? '')
      .split(' ')
      .filter(Boolean)
      .map((id) => document.getElementById(id)?.textContent)
    expect(identityLabelTexts).toEqual(['凭证', 'Claude Gateway (API Key)'])

    const apiKeyTrigger = document.querySelector<HTMLButtonElement>('[data-import-api-key]')!
    expect(apiKeyTrigger.tagName).toBe('BUTTON')
    expect(apiKeyTrigger.textContent).toBe('请选择 API 密钥')
    expect(apiKeyTrigger.closest('label')).toBeNull()
    await act(async () => apiKeyTrigger.click())
    expect(document.querySelector('input[role="combobox"]')).toBeNull()
    // 第三方身份不支持导入，不出现在 API 密钥选项中。
    expect(Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)).toEqual([
      'Production Key',
      'Staging Key',
    ])
    await act(async () => document.querySelectorAll<HTMLButtonElement>('[role="option"]')[1].click())
    expect(apiKeyTrigger.textContent).toBe('Staging Key')

    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'batch.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())

    expect(api.importUsageEvents).toHaveBeenCalledExactlyOnceWith(
      { file, identityId: '20', apiKeyId: '202' },
      expect.any(AbortSignal),
    )
  })

  it('shows in-dropdown search with dedicated placeholders when options exceed the threshold, and auto-preselects a single option', async () => {
    const manyIdentities = Array.from({ length: USAGE_EVENT_IMPORT_SEARCH_THRESHOLD + 1 }, (_, index) =>
      buildIdentity({
        id: String(index + 1),
        displayName: index === USAGE_EVENT_IMPORT_SEARCH_THRESHOLD ? 'Claude Gateway' : `Codex Node ${index + 1}`,
        auth_type: index === USAGE_EVENT_IMPORT_SEARCH_THRESHOLD ? 2 : 1,
      }),
    )
    const manyKeys = Array.from({ length: USAGE_EVENT_IMPORT_SEARCH_THRESHOLD + 1 }, (_, index) =>
      buildApiKey(String(100 + index), index === USAGE_EVENT_IMPORT_SEARCH_THRESHOLD ? 'Staging Key' : `Key ${index + 1}`),
    )
    api.fetchUsageIdentities.mockResolvedValueOnce({ identities: manyIdentities })
    api.fetchCpaApiKeys.mockResolvedValueOnce({ items: manyKeys })

    await renderModal()
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-identity]')!.click())
    const idSearch = document.querySelector<HTMLInputElement>('input[role="combobox"]')!
    expect(idSearch.placeholder).toBe('搜索凭证')
    await act(async () => setInputValue(idSearch, 'Gateway'))
    expect(Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)).toEqual(['Claude Gateway (API Key)'])
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click())

    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-api-key]')!.click())
    const keySearch = document.querySelector<HTMLInputElement>('input[role="combobox"]')!
    expect(keySearch.placeholder).toBe('搜索 API 密钥')
    await act(async () => setInputValue(keySearch, 'Staging'))
    expect(Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)).toEqual(['Staging Key'])
    await act(async () => document.querySelector<HTMLButtonElement>('[role="option"]')!.click())

    // 仅有一条活跃凭证与原生密钥时自动预选。
    await renderModal(false)
    api.fetchUsageIdentities.mockResolvedValueOnce({ identities: [identitiesFixture[0], identitiesFixture[2]] })
    api.fetchCpaApiKeys.mockResolvedValueOnce({ items: [apiKeysFixture[0], apiKeysFixture[2]] })
    await renderModal(true)
    expect(document.querySelector<HTMLButtonElement>('[data-import-identity]')?.textContent).toBe('Codex Team (OAuth)')
    expect(document.querySelector<HTMLButtonElement>('[data-import-api-key]')?.textContent).toBe('Production Key')
  })

  it('locks all closing paths while submitting, delays the submitting hint, and animates transitions and collapsed skipped rows', async () => {
    vi.useFakeTimers()
    try {
      let resolveImport!: (value: UsageEventsImportResponse) => void
      api.importUsageEvents.mockReturnValueOnce(new Promise<UsageEventsImportResponse>((resolve) => {
        resolveImport = resolve
      }))

      await renderModal()
      await selectTarget()
      const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'import.xlsx')
      await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
      await act(async () => {
        document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click()
      })

      // 提交期间立即锁定 Esc、遮罩点击、取消钮并隐藏右上角关闭按钮；提示延迟出现以免小文件闪烁弹跳。
      const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
      expect(dialog.querySelector('.modal-close-floating')).toBeNull()
      expect(dialog.querySelector<HTMLButtonElement>('[data-import-cancel]')?.disabled).toBe(true)
      expect(dialog.querySelector<HTMLButtonElement>('[data-import-submit]')?.disabled).toBe(true)
      expect(toasts()).toHaveLength(0)

      await act(async () => {
        vi.advanceTimersByTime(USAGE_EVENT_IMPORT_SUBMITTING_NOTICE_DELAY_MS)
      })
      expect(dialog.textContent).not.toContain('正在导入，请勿关闭窗口')
      expect(toasts()).toMatchObject([{ kind: 'info', message: '正在导入，请勿关闭窗口。' }])

      await act(async () => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        document.querySelector('.modal-overlay')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
      })
      expect(onClose).not.toHaveBeenCalled()

      const viewport = dialog.querySelector<HTMLElement>('[data-import-viewport]')!
      const inner = viewport.firstElementChild as HTMLElement
      vi.spyOn(viewport, 'getBoundingClientRect').mockReturnValue({
        x: 0,
        y: 0,
        top: 0,
        left: 0,
        right: 560,
        bottom: 420,
        width: 560,
        height: 420,
        toJSON: () => ({}),
      } as DOMRect)
      Object.defineProperty(inner, 'offsetHeight', { configurable: true, get: () => 280 })

      const response: UsageEventsImportResponse = {
        total_rows: 100,
        imported_count: 96,
        skipped_count: 4,
        skipped_rows: [
          { row: 2, reason: 'duplicate' },
          { row: 5, reason: 'future_time' },
          { row: 8, reason: 'invalid_tokens' },
          { row: 9, reason: 'duplicate' },
        ],
      }
      await act(async () => resolveImport(response))

      // 慢上传结束时 showSubmittingNotice 与结果态同批更新，不应二次渲染提前清掉正在进行的高度补间。
      expect(viewport.style.height).toBe('280px')
      expect(viewport.style.transition).toContain('height 280ms')
      expect(onImported).toHaveBeenCalledExactlyOnceWith(response)
      expect(dialog.querySelector<HTMLButtonElement>('.modal-close-floating')?.disabled).toBe(false)
      expect(dialog.querySelector('[data-import-viewport] [data-direction]')?.getAttribute('data-direction')).toBe('forward')
      expect(dialog.querySelector('[data-import-viewport]')?.textContent).not.toContain('导入完成')
      expect(toasts()).toMatchObject([{ kind: 'success', message: '导入完成，统计稍后更新' }])
      expect(dialog.textContent).toContain('总条数100')
      expect(dialog.textContent).toContain('已导入96')
      expect(dialog.textContent).toContain('已跳过4')

      for (const technicalTerm of ['水位', '游标', '聚合器', '热表', '归档表', '缓存', 'SSE', 'execution_id', 'api_key']) {
        expect(dialog.textContent).not.toContain(technicalTerm)
      }

      // 跳过的行默认折叠，点击触发按钮平滑切换展开/收起；全部列出时不显示「另有」提示。
      const skippedRows = dialog.querySelector<HTMLElement>('[data-import-skipped-rows]')!
      const trigger = skippedRows.querySelector<HTMLButtonElement>('[data-import-skipped-rows-trigger]')!
      const panel = document.getElementById(trigger.getAttribute('aria-controls')!)!
      expect(skippedRows.getAttribute('data-open')).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(panel.getAttribute('aria-hidden')).toBe('true')
      expect(trigger.textContent).toBe('查看跳过的行')
      expect(Array.from(skippedRows.querySelectorAll('li'), (node) => node.textContent)).toEqual([
        '第 2 行已存在',
        '第 5 行时间晚于现在',
        '第 8 行Token 数不正确',
        '第 9 行已存在',
      ])
      expect(skippedRows.textContent).not.toContain('未列出')

      await act(async () => trigger.click())
      // 展开跳过明细会主动释放尚未结束的视口高度锁，避免裁切 grid-template-rows 展开动画。
      expect(viewport.style.height).toBe('')
      expect(skippedRows.getAttribute('data-open')).toBe('true')
      expect(trigger.getAttribute('aria-expanded')).toBe('true')
      expect(panel.getAttribute('aria-hidden')).toBe('false')

      await act(async () => trigger.click())
      expect(skippedRows.getAttribute('data-open')).toBeNull()
      expect(trigger.getAttribute('aria-expanded')).toBe('false')
      expect(panel.getAttribute('aria-hidden')).toBe('true')

      const anotherButton = dialog.querySelector<HTMLButtonElement>('[data-import-another]')!
      anotherButton.focus()
      await act(async () => anotherButton.click())
      expect(dialog.querySelector('[data-import-dropzone]')).not.toBeNull()
      expect(dialog.querySelector('[data-import-result-summary]')).toBeNull()
      expect(dialog.querySelector('[data-import-viewport] [data-direction]')?.getAttribute('data-direction')).toBe('backward')
      expect(dialog.contains(document.activeElement)).toBe(true)
      // 连续导入保留上次选中的凭证与 API 密钥，但因文件已清空提交按钮仍保持禁用。
      expect(dialog.querySelector<HTMLButtonElement>('[data-import-identity]')?.textContent).toBe('Codex Team (OAuth)')
      expect(dialog.querySelector<HTMLButtonElement>('[data-import-api-key]')?.textContent).toBe('Production Key')
      expect(dialog.querySelector<HTMLButtonElement>('[data-import-submit]')?.disabled).toBe(true)
    } finally {
      vi.useRealTimers()
    }
  })

  it('omits the background sync notice when imported_count is zero', async () => {
    api.importUsageEvents.mockResolvedValueOnce({
      total_rows: 3,
      imported_count: 0,
      skipped_count: 3,
      skipped_rows: [{ row: 2, reason: 'duplicate' }, { row: 3, reason: 'duplicate' }, { row: 4, reason: 'duplicate' }],
    })

    await renderModal()
    await selectTarget()
    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'dups.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())

    expect(toasts()).toMatchObject([{ kind: 'info', message: '导入完成' }])
    expect(document.querySelector('[data-import-sync-notice]')).toBeNull()
    expect(document.querySelectorAll('[data-import-skipped-rows] li')).toHaveLength(3)
  })

  it('shows a warning with the committed count when the import stops partway', async () => {
    const response: UsageEventsImportResponse = {
      total_rows: 1500,
      imported_count: 1000,
      skipped_count: 102,
      skipped_rows: Array.from({ length: 100 }, (_, index) => ({ row: index + 2, reason: 'duplicate' as const })),
      incomplete: true,
    }
    api.importUsageEvents.mockResolvedValueOnce(response)

    await renderModal()
    await selectTarget()
    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'partial.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())

    expect(toasts()).toMatchObject([{ kind: 'warning', message: '导入未完成，可重传原文件' }])
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('已导入1000')
    expect(document.querySelector('[data-import-sync-notice]')).toBeNull()
    expect(document.querySelectorAll('[data-import-skipped-rows] li')).toHaveLength(100)
    expect(document.querySelector('[data-import-skipped-rows]')?.textContent).toContain('另有 2 行未列出')
    expect(onImported).toHaveBeenCalledExactlyOnceWith(response)
  })

  it('maps backend errors to localized messages, hides raw server or network text, and triggers onAuthRequired on 401', async () => {
    await renderModal()
    await selectTarget()
    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'bad.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))

    // 未识别的错误不展示后端或浏览器原文，统一提示导入失败。
    const cases: Array<[Error, string]> = [
      [new ApiError('raw', 413, 'file_too_large'), '文件过大，请拆分后再导入'],
      [new ApiError('internal server error', 500), '导入失败'],
      [new TypeError('Failed to fetch'), '导入失败'],
      [new ApiError('raw', 400, 'invalid_file'), 'UTF-8'],
      [new ApiError('raw', 400, 'missing_headers'), '缺少必填列'],
      [new ApiError('raw', 400, 'invalid_target'), '请重新选择'],
      [new ApiError('raw', 409, 'import_busy'), '已有导入正在进行'],
      [new ApiError('raw', 503, 'costs_busy'), '费用重算中'],
    ]

    for (const [error, expectedText] of cases) {
      api.importUsageEvents.mockRejectedValueOnce(error)
      await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())
      expect(document.querySelector('[data-import-submit-error]')).toBeNull()
      expect(toasts()).toMatchObject([{ message: expect.stringContaining(expectedText) }])
      expect(toasts()[0].message).not.toMatch(/raw|internal server|Failed to fetch/)
      if (error instanceof ApiError && error.code === 'costs_busy') expect(toasts()[0].kind).toBe('info')
    }

    useNotificationStore.getState().clear()
    api.importUsageEvents.mockRejectedValueOnce(new ApiError('Unauthorized', 401))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())
    expect(onAuthRequired).toHaveBeenCalledTimes(1)
    expect(toasts()).toHaveLength(0)
  })
})
