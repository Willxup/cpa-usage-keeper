// @vitest-environment happy-dom

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '@/i18n'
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
  USAGE_EVENT_IMPORT_TEMPLATE_FILENAME,
  buildUsageEventImportTemplateCSV,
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

  beforeEach(async () => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = true
    await i18n.changeLanguage('zh')
    onClose = vi.fn()
    onImported = vi.fn()
    onAuthRequired = vi.fn()
    api.fetchUsageIdentities.mockReset().mockResolvedValue({ identities: identitiesFixture })
    api.fetchCpaApiKeys.mockReset().mockResolvedValue({ items: apiKeysFixture })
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
    await act(async () => document.querySelector<HTMLInputElement>(selector)!.click())
    const option = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]')).find((node) => node.textContent === label)!
    await act(async () => option.click())
  }
  const selectTarget = async () => {
    await selectOption('[data-import-identity]', 'Codex Team (OAuth)')
    await selectOption('[data-import-api-key]', 'Production Key')
  }

  it('validates file extension, empty size and 32 MiB limit, and allows re-selecting the same filename after removal', async () => {
    await renderModal()
    const fileInput = document.querySelector<HTMLInputElement>('[data-import-file-input]')!
    const submitButton = () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!

    expect(fileInput.tabIndex).toBe(-1)
    expect(fileInput.getAttribute('aria-hidden')).toBe('true')
    expect(submitButton().disabled).toBe(true)

    // 不支持的扩展名被拦截并禁用确认按钮。
    await act(async () => selectInputFile(fileInput, new File(['hello'], 'notes.txt', { type: 'text/plain' })))
    expect(document.querySelector('[data-import-file-error]')?.textContent).toContain('CSV')
    expect(submitButton().disabled).toBe(true)

    // 空文件被拦截。
    await act(async () => selectInputFile(fileInput, new File([], 'empty.csv', { type: 'text/csv' })))
    expect(document.querySelector('[data-import-file-error]')?.textContent).toContain('文件是空的')
    expect(submitButton().disabled).toBe(true)

    // 超过 32 MiB 被拦截。
    const oversized = new File(['x'], 'huge.xlsx')
    Object.defineProperty(oversized, 'size', { value: USAGE_EVENT_IMPORT_MAX_FILE_SIZE_BYTES + 1 })
    await act(async () => selectInputFile(fileInput, oversized))
    expect(document.querySelector('[data-import-file-error]')?.textContent).toContain('32 MB')
    expect(submitButton().disabled).toBe(true)

    // 合法 CSV 通过校验并展示文件名与大小；凭证与 API 密钥都选好后才可提交。
    const validFile = new File(['timestamp,model,input_tokens,output_tokens\n'], 'events.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(fileInput, validFile))
    expect(fileInput.value).toBe('')
    expect(document.querySelector('[data-import-file-error]')).toBeNull()
    expect(document.querySelector('[data-import-selected-file]')?.textContent).toContain('events.csv')
    expect(submitButton().disabled).toBe(true)
    await selectOption('[data-import-identity]', 'Codex Team (OAuth)')
    expect(submitButton().disabled).toBe(true)
    await selectOption('[data-import-api-key]', 'Production Key')
    expect(submitButton().disabled).toBe(false)

    // 移除后重新选择同名文件仍正常触发 onChange 并恢复可用。
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-file-remove]')!.click())
    expect(fileInput.value).toBe('')
    expect(document.querySelector('[data-import-dropzone]')).not.toBeNull()
    expect(submitButton().disabled).toBe(true)

    await act(async () => selectInputFile(fileInput, validFile))
    expect(document.querySelector('[data-import-selected-file]')?.textContent).toContain('events.csv')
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

    const csv = buildUsageEventImportTemplateCSV()
    expect(csv.startsWith('\uFEFF')).toBe(true)
    const lines = csv.slice(1).trim().split(/\r?\n/)
    expect(lines).toHaveLength(2)
    expect(lines[0]).toBe(
      'timestamp,model,input_tokens,output_tokens,cache_read_tokens,cache_creation_tokens,reasoning_tokens,provider,endpoint,executor_type,reasoning_effort,service_tier,effective_service_tier,response_service_tier,model_alias,response_model,failed,status_code,stream,generate,latency_ms,ttft_ms,request_id,execution_id,trace_id,session_id,parent_session_id,node_kind,is_fork,is_compaction,client_ip,x_forwarded_for,user_agent',
    )
    expect(lines[1].split(',')).toHaveLength(lines[0].split(',').length)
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
    expect(document.querySelector('[data-import-identity]')?.textContent).toBe('请选择凭证')
    expect(document.querySelector('[data-import-api-key]')?.textContent).toBe('请选择 API 密钥')
    const popoverSearch = () => document.querySelector<HTMLInputElement>('[data-select-dropdown] input[role="combobox"]')!

    const identityTrigger = document.querySelector<HTMLButtonElement>('[data-import-identity]')!
    expect(identityTrigger.closest('label')).toBeNull()
    await act(async () => identityTrigger.click())
    const allIdentityOptions = Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)
    expect(allIdentityOptions).toEqual([
      'Codex Team (OAuth)',
      'Claude Gateway (API Key)',
    ])

    await act(async () => setInputValue(popoverSearch(), 'Gateway'))
    const filteredIdentities = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    expect(filteredIdentities.map((node) => node.textContent)).toEqual(['Claude Gateway (API Key)'])
    await act(async () => filteredIdentities[0].click())

    const apiKeyTrigger = document.querySelector<HTMLButtonElement>('[data-import-api-key]')!
    expect(apiKeyTrigger.closest('label')).toBeNull()
    await act(async () => apiKeyTrigger.click())
    // 第三方身份不支持导入，不出现在 API 密钥选项中。
    expect(Array.from(document.querySelectorAll('[role="option"]'), (node) => node.textContent)).toEqual([
      'Production Key',
      'Staging Key',
    ])
    await act(async () => setInputValue(popoverSearch(), 'Staging'))
    const filteredKeys = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="option"]'))
    expect(filteredKeys.map((node) => node.textContent)).toEqual(['Staging Key'])
    await act(async () => filteredKeys[0].click())

    const file = new File(['timestamp,model,input_tokens,output_tokens\n'], 'batch.csv', { type: 'text/csv' })
    await act(async () => selectInputFile(document.querySelector<HTMLInputElement>('[data-import-file-input]')!, file))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())

    expect(api.importUsageEvents).toHaveBeenCalledExactlyOnceWith(
      { file, identityId: '20', apiKeyId: '202' },
      expect.any(AbortSignal),
    )
  })

  it('locks all closing paths while submitting, then renders totals, the sync notice, and collapsed skipped rows', async () => {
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

    // 提交期间锁定 Esc、遮罩点击、取消钮并隐藏右上角关闭按钮。
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!
    expect(dialog.querySelector('.modal-close-floating')).toBeNull()
    expect(dialog.querySelector<HTMLButtonElement>('[data-import-cancel]')?.disabled).toBe(true)
    expect(dialog.querySelector<HTMLButtonElement>('[data-import-submit]')?.disabled).toBe(true)
    expect(dialog.querySelector('[data-import-submitting-notice]')).not.toBeNull()

    await act(async () => {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      document.querySelector('.modal-overlay')!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
    })
    expect(onClose).not.toHaveBeenCalled()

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

    expect(onImported).toHaveBeenCalledExactlyOnceWith(response)
    expect(dialog.querySelector<HTMLButtonElement>('.modal-close-floating')?.disabled).toBe(false)
    expect(dialog.querySelector('[data-import-result-summary]')?.getAttribute('data-variant')).toBe('success')
    expect(dialog.querySelector('[data-import-result-summary]')?.textContent).toBe('导入完成')
    expect(dialog.textContent).toContain('总条数100')
    expect(dialog.textContent).toContain('已导入96')
    expect(dialog.textContent).toContain('已跳过4')

    const syncNotice = dialog.querySelector('[data-import-sync-notice]')
    expect(syncNotice?.textContent).toContain('关闭后即可在列表中查看')
    for (const technicalTerm of ['水位', '游标', '聚合器', '热表', '归档表', '缓存', 'SSE', 'execution_id', 'api_key']) {
      expect(dialog.textContent).not.toContain(technicalTerm)
    }

    // 跳过的行默认折叠，展开后按行号列出原因；全部列出时不显示「另有」提示。
    const skippedRows = dialog.querySelector<HTMLDetailsElement>('[data-import-skipped-rows]')!
    expect(skippedRows.open).toBe(false)
    expect(skippedRows.querySelector('summary')?.textContent).toBe('查看跳过的行')
    expect(Array.from(skippedRows.querySelectorAll('li'), (node) => node.textContent)).toEqual([
      '第 2 行已存在',
      '第 5 行时间晚于现在',
      '第 8 行Token 数不正确',
      '第 9 行已存在',
    ])
    expect(skippedRows.textContent).not.toContain('未列出')

    await act(async () => dialog.querySelector<HTMLButtonElement>('[data-import-another]')!.click())
    expect(dialog.querySelector('[data-import-dropzone]')).not.toBeNull()
    expect(dialog.querySelector('[data-import-result-summary]')).toBeNull()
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

    expect(document.querySelector('[data-import-result-summary]')?.getAttribute('data-variant')).toBe('info')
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

    const summary = document.querySelector('[data-import-result-summary]')
    expect(summary?.getAttribute('data-variant')).toBe('warning')
    expect(summary?.textContent).toContain('部分记录未导入，请稍后重新导入同一文件')
    expect(document.querySelector('[role="dialog"]')?.textContent).toContain('已导入1000')
    expect(document.querySelector('[data-import-sync-notice]')).not.toBeNull()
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
      [new ApiError('internal server error', 500), '导入失败，请稍后重试'],
      [new TypeError('Failed to fetch'), '导入失败，请稍后重试'],
      [new ApiError('raw', 400, 'invalid_file'), 'UTF-8'],
      [new ApiError('raw', 400, 'missing_headers'), '缺少必填列'],
      [new ApiError('raw', 400, 'invalid_target'), '请重新选择'],
      [new ApiError('raw', 409, 'import_busy'), '已有导入正在进行'],
      [new ApiError('raw', 503, 'costs_busy'), '重新计算费用'],
    ]

    for (const [error, expectedText] of cases) {
      api.importUsageEvents.mockRejectedValueOnce(error)
      await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())
      expect(document.querySelector('[data-import-submit-error]')?.textContent).toContain(expectedText)
    }

    api.importUsageEvents.mockRejectedValueOnce(new ApiError('Unauthorized', 401))
    await act(async () => document.querySelector<HTMLButtonElement>('[data-import-submit]')!.click())
    expect(onAuthRequired).toHaveBeenCalledTimes(1)
  })
})
