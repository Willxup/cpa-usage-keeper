import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/ui/FormField'
import { IconButton } from '@/components/ui/IconButton'
import { IconGitBranch, IconPlus, IconTrash2, IconInfo, IconChevronDown } from '@/components/ui/icons'
import { InlineNotice } from '@/components/ui/InlineNotice'
import { Input } from '@/components/ui/Input'
import { Modal } from '@/components/ui/Modal'
import { PortalTooltip, usePortalTooltip } from '@/components/ui/PortalTooltip'
import { SwitchControl } from '@/components/ui/SwitchControl'
import { Select } from '@/components/ui/Select'
import { useCallback, useEffect, useId, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ApiError } from '@/lib/api'
import type { ModelPricingConfig, PricingBasePrices, PricingCacheWriteTier, PricingConditionalMultiplier, PricingPriceBranch, PricingStyle } from '@/lib/types'
import { cacheWriteTierLabels, type CacheWriteDurationLabel } from './cacheWriteTier'
import { ModelPricingBranchEditor } from './ModelPricingBranchEditor'
import { PricingFieldHeading } from './PricingFieldHeading'
import { PricingBranchMatch, PricingDraftPreview } from './PricingDraftPreview'
import { findPricingBranchConflicts, makePricingBranchDraft, validatePricingBranchDraft, type PricingBranchDraft, type PricingDraftPrices, type RequiredPriceKey } from './pricingBranchDraft'
import styles from './PricingSettings.module.scss'

// 标题保留两行；鼠标、键盘与触屏均可查看完整模型名称。
function ModelNameTitle({ name }: { name: string }) {
  const { tooltip, showOnMouseEnter, hideOnMouseLeave, showOnFocus, hideOnBlur, dismiss } = usePortalTooltip()
  return <><button type="button" className={styles.modelTitleName}
    onMouseEnter={(event) => showOnMouseEnter([name], event.currentTarget)}
    onMouseLeave={(event) => hideOnMouseLeave(event.currentTarget)}
    onFocus={(event) => showOnFocus([name], event.currentTarget)}
    onBlur={(event) => hideOnBlur(event.currentTarget)}
    onClick={(event) => showOnFocus([name], event.currentTarget)}
    onKeyDown={(event) => { if (event.key === 'Escape' && dismiss()) event.stopPropagation() }}>
    <span>{name}</span></button><PortalTooltip tooltip={tooltip} /></>
}

type PriceKey = RequiredPriceKey | 'cache_write_long'
type DraftRule = { id: number; key: string; value: string; multiplier: string }
type FieldErrors = Record<string, string>

interface EditorDraft {
  model: string
  pricingStyle: PricingStyle
  tieredEnabled: boolean
  prices: PricingDraftPrices
  defaultTier: PricingCacheWriteTier
  modelMultiplier: string
  rules: DraftRule[]
  branches: PricingBranchDraft[]
}

type BranchSession = { draft: PricingBranchDraft; originalId: string | null; mode: 'add' | 'edit' | 'copy'; errors?: FieldErrors; conflictIds?: string[] }

export interface ModelPricingEditorProps {
  open: boolean
  initialConfig: ModelPricingConfig | null
  // 复制新增的来源：带入全部配置，目标模型留空由用户选择。
  copySource?: ModelPricingConfig | null
  modelOptions: string[]
  timezone?: string
  locked?: boolean
  onClose: () => void
  onSave: (config: ModelPricingConfig) => Promise<unknown>
}

const priceKeys: RequiredPriceKey[] = ['input', 'output', 'cache_read', 'cache_write']
let nextBranchSerial = 0

// 分支 id 只需在配置内稳定唯一，局域网 HTTP 页面也能创建草稿。
const newBranchId = (branches: PricingBranchDraft[]): string => {
  let id: string
  do {
    id = `branch-${Date.now().toString(36)}-${(++nextBranchSerial).toString(36)}`
  } while (branches.some((branch) => branch.id === id))
  return id
}

// 将已保存数值转为编辑字符串，空白与合法零价分开；已有配置不被草稿修改。
const makeDraft = (config: ModelPricingConfig | null, model: string): EditorDraft => ({
  model,
  pricingStyle: config?.pricing_style ?? 'openai',
  tieredEnabled: Boolean(config?.cache_write_default_tier),
  prices: {
    input: config?.base_prices.input.toString() ?? '',
    output: config?.base_prices.output.toString() ?? '',
    cache_read: config?.base_prices.cache_read.toString() ?? '',
    cache_write: config?.base_prices.cache_write.toString() ?? '',
    ...(config?.base_prices.cache_write_long !== undefined ? { cache_write_long: config.base_prices.cache_write_long?.toString() ?? '' } : {}),
  },
  defaultTier: config?.cache_write_default_tier ?? 'short',
  modelMultiplier: config?.model_multiplier.toString() ?? '1',
  rules: config?.conditional_multipliers.map((rule, id) => ({
    id, key: rule.key, value: rule.value, multiplier: rule.multiplier.toString(),
  })) ?? [],
  branches: config?.branches.map((branch) => makePricingBranchDraft(branch, {
    input: branch.prices.input.toString(), output: branch.prices.output.toString(),
    cache_read: branch.prices.cache_read.toString(), cache_write: branch.prices.cache_write.toString(),
  }, branch.id)) ?? [],
})

const displayDraftPrice = (raw: string | undefined): string => raw?.trim() ? `$${raw.trim()}` : '—'

// 表单接受有限非负数，空串不按 Number 的隐式规则转成免费。
const finiteNonNegative = (raw: string): number | null => {
  if (!raw.trim()) return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

// 组错误通常来自价格或倍率组合校验，标出组内数值输入并聚焦第一个。
const editableErrorPaths = (path: string, ruleCount: number): string[] => {
  if (path === 'base_prices') return [...priceKeys, 'cache_write_long'].map((key) => `base_prices.${key}`)
  if (path === 'conditional_multipliers') return Array.from({ length: ruleCount }, (_, index) => `conditional_multipliers[${index}].multiplier`)
  const rule = /^conditional_multipliers\[(\d+)\](?:\.(key|value|multiplier))?$/.exec(path)
  if (rule) return Number(rule[1]) < ruleCount ? [`conditional_multipliers[${rule[1]}].${rule[2] ?? 'multiplier'}`] : []
  if (path === 'model' || path === 'pricing_style' || path === 'model_multiplier' || path === 'cache_write_default_tier' ||
    /^base_prices\.(input|output|cache_read|cache_write|cache_write_long)$/.test(path)) return [path]
  return []
}

// 校验本地必填与数值后生成完整保存体；权威字段支持及组合费用校验由后端执行。
function validatedConfig(draft: EditorDraft, cacheWriteLongEdited: boolean): { config: ModelPricingConfig | null; errors: FieldErrors } {
  const errors: FieldErrors = {}
  if (!draft.model.trim()) errors.model = 'required'
  const prices = {} as PricingBasePrices
  for (const key of priceKeys) {
    const value = finiteNonNegative(draft.prices[key])
    if (value === null) errors[`base_prices.${key}`] = 'invalid'
    else prices[key] = value
  }
  // 关闭分层时隐藏长档字段：未触碰则省略以保留服务端原值，显式清空仍提交 null，
  // 含非法草稿则跳过报错并省略，重新开启分层时恢复原草稿校验。
  if (draft.prices.cache_write_long !== undefined && (draft.tieredEnabled || cacheWriteLongEdited)) {
    const raw = draft.prices.cache_write_long.trim()
    const value = raw ? finiteNonNegative(raw) : null
    if (raw && value === null) {
      if (draft.tieredEnabled) errors['base_prices.cache_write_long'] = 'invalid'
    } else prices.cache_write_long = value
  }
  const multiplier = finiteNonNegative(draft.modelMultiplier)
  if (multiplier === null) errors.model_multiplier = 'invalid'
  const rules: PricingConditionalMultiplier[] = []
  const seen = new Set<string>()
  draft.rules.forEach((rule, index) => {
    const key = rule.key.trim().toLowerCase()
    const value = rule.value.trim()
    const factor = finiteNonNegative(rule.multiplier)
    if (!key) errors[`conditional_multipliers[${index}].key`] = 'required'
    if (!value) errors[`conditional_multipliers[${index}].value`] = 'required'
    if (factor === null) errors[`conditional_multipliers[${index}].multiplier`] = 'invalid'
    const pair = `${key}\u0000${value}`
    if (key && value && seen.has(pair)) errors[`conditional_multipliers[${index}].key`] = 'duplicate'
    seen.add(pair)
    if (key && value && factor !== null) rules.push({ key, value, multiplier: factor })
  })
  if (Object.keys(errors).length || multiplier === null) return { config: null, errors }
  return {
    config: {
      model: draft.model.trim(), pricing_style: draft.pricingStyle, base_prices: prices,
      cache_write_default_tier: draft.tieredEnabled ? draft.defaultTier : null,
      model_multiplier: multiplier, conditional_multipliers: rules,
      branches: [],
    },
    errors,
  }
}

// 单窗编辑默认价格、模型倍率与条件倍率，提交失败才展示字段错误；取消不保存。
export function ModelPricingEditor({ open, initialConfig, copySource = null, modelOptions, timezone, locked = false, onClose, onSave }: ModelPricingEditorProps) {
  const { t } = useTranslation()
  const formId = useId().replaceAll(':', '')
  const formRef = useRef<HTMLFormElement | null>(null)
  const previewInitialized = useRef(false)
  const conditionsRef = useRef<HTMLDetailsElement | null>(null)
  const baseConfig = initialConfig ?? copySource
  const nextRuleId = useRef(baseConfig?.conditional_multipliers.length ?? 0)
  const focusPath = useRef<string | null>(null)
  // 新模型没有服务端原值可保留，复制时始终提交来源的长档价，关闭分层也不丢失。
  const cacheWriteLongEdited = useRef(Boolean(copySource))
  const tierTouched = useRef(false)
  const [draft, setDraft] = useState(() => makeDraft(baseConfig, copySource ? '' : initialConfig?.model ?? modelOptions[0] ?? ''))
  const initialDraft = useRef(JSON.stringify(draft))
  const dirty = JSON.stringify(draft) !== initialDraft.current
  const [errors, setErrors] = useState<FieldErrors>({})
  const [requestError, setRequestError] = useState('')
  const [saving, setSaving] = useState(false)
  const [shakeAttempt, setShakeAttempt] = useState(0)
  const [branchSession, setBranchSession] = useState<BranchSession | null>(null)
  // 空分支与空条件默认折叠降噪，已有配置时打开即见；校验出错时仍自动展开定位。
  const [conditionsOpen, setConditionsOpen] = useState(() => Boolean(baseConfig?.conditional_multipliers.length))
  const [branchesOpen, setBranchesOpen] = useState(() => Boolean(baseConfig?.branches.length))
  const [previewOpen, setPreviewOpen] = useState(false)

  const attachForm = useCallback((node: HTMLFormElement | null) => {
    formRef.current = node
    if (!node || previewInitialized.current) return
    // Modal 延后挂载内容，因此以实际表单节点首次出现时的宽度初始化预览展开状态。
    const computed = window.getComputedStyle(node)
    const availableWidth = node.clientWidth - (parseFloat(computed.paddingLeft) || 0) - (parseFloat(computed.paddingRight) || 0)
    setPreviewOpen(availableWidth >= 880)
    previewInitialized.current = true
  }, [])

  useEffect(() => {
    if (!focusPath.current) return
    const path = focusPath.current
    focusPath.current = null
    if (path.startsWith('conditional_multipliers')) {
      if (conditionsRef.current) conditionsRef.current.open = true
      setConditionsOpen(true)
    }
    const field = [...(formRef.current?.querySelectorAll<HTMLElement>('[data-pricing-field]') ?? [])]
      .find((element) => element.dataset.pricingField === path)
    const target = field ?? formRef.current?.querySelector<HTMLElement>('[data-pricing-field="request-error"]')
    target?.focus()
  }, [errors, requestError, shakeAttempt])

  const clearError = (path: string) => {
    setErrors((current) => {
      if (!current[path]) return current
      const next = { ...current }
      delete next[path]
      return next
    })
    setRequestError('')
  }

  const changePricingStyle = (value: string) => {
    const nextStyle = value as PricingStyle
    setDraft((current) => ({
      ...current,
      pricingStyle: nextStyle,
      // 仅空白新建且未手动操作过分层开关时按风格默认联动；手动拨过、复制或编辑已有模型时保持开关状态不变。
      tieredEnabled: !baseConfig && !tierTouched.current ? nextStyle === 'claude' : current.tieredEnabled,
    }))
    clearError('pricing_style')
  }

  const toggleTieredCacheWrite = (tieredEnabled: boolean) => {
    if (saving || locked) return
    tierTouched.current = true
    setDraft((current) => ({ ...current, tieredEnabled }))
    clearError('cache_write_default_tier')
    clearError('base_prices.cache_write_long')
  }

  const editPrice = (key: PriceKey, value: string) => {
    if (key === 'cache_write_long') cacheWriteLongEdited.current = true
    setDraft((current) => ({ ...current, prices: { ...current.prices, [key]: value } }))
    clearError(`base_prices.${key}`)
  }

  const editRule = (id: number, field: 'key' | 'value' | 'multiplier', value: string) => {
    const index = draft.rules.findIndex((rule) => rule.id === id)
    setDraft((current) => ({
      ...current,
      rules: current.rules.map((rule) => rule.id === id ? { ...rule, [field]: value } : rule),
    }))
    if (index >= 0) clearError(`conditional_multipliers[${index}].${field}`)
  }

  // 新增和复制先创建独立子草稿；原分支直到子保存时才被替换。
  const openBranch = (mode: BranchSession['mode'], branch?: PricingBranchDraft) => {
    const id = mode === 'edit' ? branch!.id : newBranchId(draft.branches)
    const source = branch ? { ...branch, context: { ...branch.context }, period: { ...branch.period }, prices: { ...branch.prices } }
      : makePricingBranchDraft(null, draft.prices, id)
    const branchDraft = { ...source, id, name: mode === 'copy' ? `${source.name} ${t('usage_stats.pricing_settings_copy_suffix')}` : source.name }
    setBranchSession({ draft: branchDraft, originalId: mode === 'edit' ? branch!.id : null, mode })
  }

  const saveBranch = (branchDraft: PricingBranchDraft) => {
    // 子保存只写模型草稿；离开弹窗前不会向后端提交配置。
    setDraft((current) => ({
      ...current,
      branches: branchSession?.originalId
        ? current.branches.map((branch) => branch.id === branchSession.originalId ? branchDraft : branch)
        : [...current.branches, branchDraft],
    }))
    setBranchSession(null)
  }

  // 完整保存发现分支错误时回到对应子编辑，保持其余模型草稿。
  const openInvalidBranch = (index: number, branchErrors: FieldErrors, conflictIds: string[] = []) => {
    const branch = draft.branches[index]
    if (!branch) return
    setBranchSession({ draft: branch, originalId: branch.id, mode: 'edit', errors: branchErrors, conflictIds })
  }

  // 先定位草稿错误，再提交一次完整配置；服务端字段错误映射回控件，网络错误保留草稿。
  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (saving || locked) return
    const validated = validatedConfig(draft, cacheWriteLongEdited.current)
    if (!validated.config) {
      setRequestError('')
      setErrors(validated.errors)
      setShakeAttempt((attempt) => attempt + 1)
      focusPath.current = Object.keys(validated.errors)[0] ?? null
      return
    }
    const parsedBranches: PricingPriceBranch[] = []
    for (const [index, branch] of draft.branches.entries()) {
      const checked = validatePricingBranchDraft(branch, [], draft.tieredEnabled)
      if (!checked.branch) {
        openInvalidBranch(index, checked.errors, checked.conflictBranchIds)
        return
      }
      parsedBranches.push(checked.branch)
    }
    const conflicts = findPricingBranchConflicts(parsedBranches)
    if (conflicts.length) {
      const conflict = conflicts[0]
      openInvalidBranch(conflict.indices[0], { context: 'conflict', period: 'conflict' }, conflict.branchIds)
      return
    }
    validated.config.branches = parsedBranches
    // 保存只提交完整配置；写入成功后的列表刷新失败由 hook 单独报告。
    setSaving(true)
    setRequestError('')
    try {
      await onSave(validated.config)
      onClose()
    } catch (failure) {
      if (failure instanceof ApiError) {
        const branchField = failure.fields?.find((field) => /^branches\[(\d+)\]/.test(field.path))
        const match = branchField && /^branches\[(\d+)\](?:\.(.+))?$/.exec(branchField.path)
        if (match && Number(match[1]) < draft.branches.length) {
          const path = match[2] ?? 'context'
          const branchErrors = path === 'prices'
            ? Object.fromEntries([...priceKeys, 'cache_write_long'].map((key) => [`prices.${key}`, branchField.code]))
            : { [path]: branchField.code }
          openInvalidBranch(Number(match[1]), branchErrors, branchField.branch_ids ?? [])
          return
        }
      }
      const fieldErrors: FieldErrors = {}
      let unmapped = false
      if (failure instanceof ApiError) {
        failure.fields?.forEach((field) => {
          const paths = editableErrorPaths(field.path, draft.rules.length)
          if (paths.length) paths.forEach((path) => { fieldErrors[path] = field.code })
          else unmapped = true
        })
      }
      setErrors(fieldErrors)
      setShakeAttempt((attempt) => attempt + 1)
      focusPath.current = Object.keys(fieldErrors)[0] ?? null
      const conflict = failure instanceof ApiError ? failure.fields?.find((field) => field.branch_ids?.length) : null
      const names = conflict?.branch_ids?.map((id) => draft.branches.find((branch) => branch.id === id)?.name ?? id)
      const showSummary = !Object.keys(fieldErrors).length || unmapped || Boolean(names?.length)
      setRequestError(showSummary
        ? `${failure instanceof Error ? failure.message : t('usage_stats.pricing_settings_save_failed')}${names?.length ? ` · ${names.join(' / ')}` : ''}`
        : '')
      if (!Object.keys(fieldErrors).length) focusPath.current = 'request-error'
    } finally {
      setSaving(false)
    }
  }

  const field = (path: string, label: string, value: string, onChange: (value: string) => void, type = 'text', duration?: CacheWriteDurationLabel) => {
    const error = errors[path]
    const errorText = error
      ? t(`usage_stats.pricing_settings_error_${['required', 'invalid', 'duplicate', 'conflict'].includes(error) ? error : 'invalid'}`)
      : undefined
    const shake = error && shakeAttempt ? (shakeAttempt % 2 ? 'odd' : 'even') : undefined
    return <FormField
      key={path}
      as="label"
      id={`${formId}-${path.replace(/[^a-z0-9]/gi, '-')}`}
      className={styles.field}
      label={<PricingFieldHeading label={label} duration={duration} />}
      labelClassName={styles.fieldLabel}
      error={errorText}
      srOnlyError
      data-shake={shake}
    >
      <Input
        type={type}
        min={type === 'number' ? 0 : undefined}
        step={type === 'number' ? 'any' : undefined}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        disabled={saving || locked}
        data-pricing-field={path}
        invalid={Boolean(error)}
        className={shake === 'odd' ? styles.shakeOdd : shake === 'even' ? styles.shakeEven : undefined}
      />
    </FormField>
  }

  const tierLabels = cacheWriteTierLabels(draft.pricingStyle)
  const inlineControls = <div className={styles.inlineControls} data-pricing-inline-controls>
    <FormField
      as="div"
      id={`${formId}-pricing-style`}
      className={styles.styleField}
      label={t('usage_stats.model_price_style')}
      labelClassName={styles.fieldLabel}
      error={errors.pricing_style ? t('usage_stats.pricing_settings_error_invalid') : undefined}
      data-shake={errors.pricing_style && shakeAttempt ? shakeAttempt % 2 ? 'odd' : 'even' : undefined}
      srOnlyError
    >
      <Select
        className={styles.styleSelect}
        value={draft.pricingStyle}
        disabled={saving || locked}
        dataAttributes={{ 'data-pricing-field': 'pricing_style' }}
        ariaInvalid={Boolean(errors.pricing_style)}
        triggerClassName={errors.pricing_style && shakeAttempt ? (shakeAttempt % 2 ? styles.shakeOdd : styles.shakeEven) : undefined}
        options={['openai', 'claude'].map((value) => ({ value, label: t(`usage_stats.model_price_style_${value}`) }))}
        onChange={changePricingStyle}
      />
    </FormField>
    <SwitchControl
      label={t('usage_stats.pricing_settings_tiered_cache_write')}
      labelClassName={styles.fieldLabel}
      checked={draft.tieredEnabled}
      disabled={saving || locked}
      inputProps={{ 'data-pricing-field': 'cache_write_tiered' }}
      onChange={toggleTieredCacheWrite}
    />
  </div>

  return <Modal open={open} title={<span className={styles.editorTitle}>{initialConfig ? <ModelNameTitle name={initialConfig.model} />
    : copySource ? <ModelNameTitle name={t('usage_stats.pricing_settings_copy_title', { model: copySource.model })} />
      : t('usage_stats.pricing_settings_editor_title')}{dirty ? <span className={styles.dirtyBadge}>{t('usage_stats.pricing_settings_unsaved')}</span> : null}</span>}
    width={1120} bodyPadding="flush" bodyClassName={styles.editorModalBody} footerClassName={styles.editorModalFooter} closeDisabled={saving} onClose={onClose}
    footer={branchSession ? <div className={styles.editorFooter}>
      <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.editorFooterButton}`} onClick={() => setBranchSession(null)}>{t('common.cancel')}</Button>
      <Button type="submit" form={`${formId}-branch`} appearance="action" className={`${styles.actionButton} ${styles.editorFooterButton}`} disabled={locked}>{t('usage_stats.pricing_settings_save_branch')}</Button>
    </div> : <div className={styles.editorFooter}>
      <p className={styles.historyNotice}><IconInfo size={16} />{t('usage_stats.pricing_settings_history_notice')}</p>
        <div className={styles.footerActions}>
        <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.editorFooterButton}`} disabled={saving} onClick={onClose}>{t('common.cancel')}</Button>
        <Button type="submit" form={formId} appearance="action" className={`${styles.actionButton} ${styles.editorFooterButton}`} disabled={locked} loading={saving}>{t('common.save')}</Button>
        </div>
      </div>}>
    {branchSession ? <ModelPricingBranchEditor formId={`${formId}-branch`} key={branchSession.draft.id} initialDraft={branchSession.draft}
      otherBranches={draft.branches.filter((branch) => branch.id !== branchSession.originalId)}
      pricingStyle={draft.pricingStyle} tieredEnabled={draft.tieredEnabled} mode={branchSession.mode} timezone={timezone} locked={locked} initialErrors={branchSession.errors}
      initialConflictBranchIds={branchSession.conflictIds}
      onCancel={() => setBranchSession(null)} onSave={(branchDraft) => saveBranch(branchDraft)} />
      : <form id={formId} ref={attachForm} className={styles.editorBody} noValidate onSubmit={(event) => void submit(event)}>
      <div className={styles.settingsLayout}>
      <div className={styles.configColumn}>
      {!initialConfig ? <div className={`${styles.editorTopBar} ${styles.editorTopBarAdd}`} data-pricing-top-bar>
        <FormField
          as="div"
          id={`${formId}-model`}
          className={styles.modelField}
          label={t('usage_stats.pricing_settings_model')}
          labelClassName={styles.fieldLabel}
          error={errors.model ? t(`usage_stats.pricing_settings_error_${errors.model === 'required' ? 'model_required' : 'invalid'}`) : undefined}
          srOnlyError
          data-shake={errors.model && shakeAttempt ? shakeAttempt % 2 ? 'odd' : 'even' : undefined}
        >
          <Select
            className={styles.modelSelect}
            value={draft.model}
            disabled={saving || locked}
            dataAttributes={{ 'data-pricing-field': 'model' }}
            ariaInvalid={Boolean(errors.model)}
            triggerClassName={errors.model && shakeAttempt ? (shakeAttempt % 2 ? styles.shakeOdd : styles.shakeEven) : undefined}
            options={modelOptions.map((model) => ({ value: model, label: model }))}
            placeholder={t('usage_stats.pricing_settings_select_model')}
            search={{ placeholder: t('usage_stats.pricing_settings_search'), noResultsText: t('usage_stats.models_no_matches') }}
            onChange={(model) => {
              setDraft((current) => ({ ...current, model }))
              setErrors({}); setRequestError(''); setShakeAttempt(0); focusPath.current = null
            }}
          />
        </FormField>
        {inlineControls}
      </div> : null}
      <div className={styles.defaultPricesSection}>
        {initialConfig ? <div className={`${styles.editorTopBar} ${styles.sectionHeading}`} data-pricing-top-bar>
          <h3>{t('usage_stats.pricing_settings_default_prices')}</h3>
          {inlineControls}
        </div> : <div className={styles.sectionHeading}><h3>{t('usage_stats.pricing_settings_default_prices')}</h3></div>}
        <div className={styles.defaultPricesCard} data-pricing-default-card>
          <div className={`${styles.priceGrid} ${draft.tieredEnabled ? styles.tieredPriceGrid : ''}`}>
            {priceKeys.map((key) => field(`base_prices.${key}`, t(`usage_stats.pricing_settings_${key}`), draft.prices[key], (value) => editPrice(key, value), 'number', key === 'cache_write' && draft.tieredEnabled ? tierLabels.short : undefined))}
            {draft.tieredEnabled ? <>
              {field('base_prices.cache_write_long', t('usage_stats.pricing_settings_cache_write'), draft.prices.cache_write_long ?? '', (value) => editPrice('cache_write_long', value), 'number', tierLabels.long)}
              <FormField
                as="div"
                id={`${formId}-cache-write-default`}
                className={styles.field}
                label={t('usage_stats.pricing_settings_cache_write_default_tier')}
                labelClassName={styles.fieldLabel}
                error={errors.cache_write_default_tier ? t('usage_stats.pricing_settings_error_invalid') : undefined}
                srOnlyError
                data-shake={errors.cache_write_default_tier && shakeAttempt ? shakeAttempt % 2 ? 'odd' : 'even' : undefined}
              >
                <Select value={draft.defaultTier} disabled={saving || locked} dataAttributes={{ 'data-pricing-field': 'cache_write_default_tier' }}
                  ariaInvalid={Boolean(errors.cache_write_default_tier)}
                  triggerClassName={errors.cache_write_default_tier && shakeAttempt ? (shakeAttempt % 2 ? styles.shakeOdd : styles.shakeEven) : undefined}
                  options={[{ value: 'short', label: tierLabels.short }, { value: 'long', label: tierLabels.long }]}
                  onChange={(value) => { setDraft((current) => ({ ...current, defaultTier: value as PricingCacheWriteTier })); clearError('cache_write_default_tier') }} />
              </FormField>
            </> : null}
          </div>
          <div className={`${styles.multiplierRow} ${draft.tieredEnabled ? styles.tieredMultiplierRow : ''}`}>
            {field('model_multiplier', t('usage_stats.pricing_settings_model_multiplier'), draft.modelMultiplier,
              (value) => { setDraft((current) => ({ ...current, modelMultiplier: value })); clearError('model_multiplier') }, 'number')}
            <span>{t('usage_stats.pricing_settings_multiplier_hint')}</span>
          </div>
        </div>
      </div>

      <details className={styles.branchSection} data-pricing-branches open={branchesOpen}
        onToggle={(event) => setBranchesOpen(event.currentTarget.open)}>
        <summary className={styles.conditionSummary}>
          <strong>{t('usage_stats.pricing_settings_branches')}</strong><span>{draft.branches.length}</span><IconChevronDown size={16} />
        </summary>
        <div className={styles.branchBody}>
          {draft.branches.length ? draft.branches.map((branch) => <article key={branch.id} className={styles.branchCard} data-pricing-branch-id={branch.id}>
            <div className={styles.branchIdentity}>
              <strong className={styles.branchName}><IconGitBranch size={16} aria-hidden="true" /><span>{branch.name || t('usage_stats.pricing_settings_unnamed_branch')}</span></strong>
              <PricingBranchMatch branch={branch} timezone={timezone} />
            </div>
            <div className={styles.branchRates}>{priceKeys.map((key) => <span key={key}>
              {t(`usage_stats.pricing_settings_${key}`)}
              <strong>{key === 'cache_write' && draft.tieredEnabled
                ? `${displayDraftPrice(branch.prices.cache_write)} / ${displayDraftPrice(branch.prices.cache_write_long)}`
                : displayDraftPrice(branch.prices[key])}</strong>
            </span>)}</div>
            <div className={styles.branchActions}>
              <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.branchActionButton}`} disabled={saving || locked} data-branch-action="edit"
                aria-label={t('usage_stats.pricing_settings_edit_branch_named', { name: branch.name })}
                onClick={() => openBranch('edit', branch)}>{t('common.edit')}</Button>
              <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.branchActionButton}`} disabled={saving || locked} data-branch-action="copy"
                aria-label={t('usage_stats.pricing_settings_copy_branch_named', { name: branch.name })}
                onClick={() => openBranch('copy', branch)}>{t('usage_stats.pricing_settings_copy')}</Button>
              <IconButton type="button" variant="danger" disabled={saving || locked} data-branch-action="delete" className={styles.iconDelete}
                ariaLabel={t('usage_stats.pricing_settings_delete_branch_named', { name: branch.name })}
                onClick={() => { setDraft((current) => ({ ...current, branches: current.branches.filter((item) => item.id !== branch.id) })); setRequestError('') }}>
                <IconTrash2 size={16} />
              </IconButton>
            </div>
          </article>) : null}
          <div className={styles.conditionFooter}>
            <p className={styles.hint}>{t('usage_stats.pricing_settings_branches_hint')}</p>
            <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.conditionFooterButton}`} disabled={saving || locked}
              onClick={() => openBranch('add')}><IconPlus size={16} />{t('usage_stats.pricing_settings_add_branch')}</Button>
          </div>
        </div>
      </details>

      <details ref={conditionsRef} className={styles.conditionSection} data-pricing-conditions open={conditionsOpen}
        onToggle={(event) => setConditionsOpen(event.currentTarget.open)}>
        <summary className={styles.conditionSummary}>
          <strong>{t('usage_stats.pricing_settings_conditions')}</strong>
          <span>{draft.rules.length}</span><IconChevronDown size={16} />
        </summary>
        <div className={styles.conditionBody}>
        {draft.rules.map((rule, index) => <div className={styles.conditionRow} key={rule.id}>
          {field(`conditional_multipliers[${index}].key`, t('usage_stats.model_price_rules_key'), rule.key,
            (value) => editRule(rule.id, 'key', value))}
          {field(`conditional_multipliers[${index}].value`, t('usage_stats.model_price_rules_value'), rule.value,
            (value) => editRule(rule.id, 'value', value))}
          {field(`conditional_multipliers[${index}].multiplier`, t('usage_stats.model_price_rules_multiplier'), rule.multiplier,
            (value) => editRule(rule.id, 'multiplier', value), 'number')}
          <IconButton type="button" variant="danger" className={styles.iconDelete} disabled={saving || locked} ariaLabel={t('usage_stats.pricing_settings_delete_condition')}
            onClick={() => { setDraft((current) => ({ ...current, rules: current.rules.filter((item) => item.id !== rule.id) })); setErrors({}) }}>
            <IconTrash2 size={16} />
          </IconButton>
        </div>)}
        <div className={styles.conditionFooter}>
        <p className={styles.hint}>{t('usage_stats.pricing_settings_conditions_hint')}</p>
        <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.conditionFooterButton}`} disabled={saving || locked}
          onClick={() => setDraft((current) => ({ ...current, rules: [...current.rules, { id: nextRuleId.current++, key: '', value: '', multiplier: '1' }] }))}>
          <IconPlus size={16} />{t('usage_stats.pricing_settings_add_condition')}
        </Button>
        </div>
        </div>
      </details>


      </div>
      <PricingDraftPreview prices={draft.prices} pricingStyle={draft.pricingStyle} tieredEnabled={draft.tieredEnabled} modelMultiplier={draft.modelMultiplier} branches={draft.branches}
        conditions={draft.rules} open={previewOpen} onToggle={setPreviewOpen} showBranchMatches branchTimezone={timezone} />
      </div>
      {requestError ? <InlineNotice tabIndex={-1} variant="danger" role="alert" data-pricing-field="request-error">{requestError}</InlineNotice> : null}

    </form>
    }
  </Modal>
}
