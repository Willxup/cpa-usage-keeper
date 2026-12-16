import { Button } from '@/components/ui/Button'
import { FormField } from '@/components/ui/FormField'
import { InlineNotice } from '@/components/ui/InlineNotice'
import { Input } from '@/components/ui/Input'
import { PillSwitcher } from '@/components/ui/PillSwitcher'
import { Select } from '@/components/ui/Select'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import type { PricingPriceBranch, PricingStyle } from '@/lib/types'
import { cacheWriteTierLabels, type CacheWriteDurationLabel } from './cacheWriteTier'
import { PricingFieldHeading } from './PricingFieldHeading'
import { validatePricingBranchDraft, type PricingBranchDraft, type RequiredPriceKey } from './pricingBranchDraft'
import styles from './PricingSettings.module.scss'

type FieldErrors = Record<string, string>
const priceKeys: RequiredPriceKey[] = ['input', 'output', 'cache_read', 'cache_write']

interface ModelPricingBranchEditorProps {
  formId: string
  initialDraft: PricingBranchDraft
  otherBranches: PricingBranchDraft[]
  mode: 'add' | 'edit' | 'copy'
  pricingStyle: PricingStyle
  tieredEnabled: boolean
  timezone?: string
  locked?: boolean
  initialErrors?: FieldErrors
  initialConflictBranchIds?: string[]
  onCancel: () => void
  onSave: (draft: PricingBranchDraft, branch: PricingPriceBranch) => void
}

// 组级冲突落到当前可修改的条件控件，仍保留 helper 给出的原字段合同。
function visibleErrorPath(path: string, draft: PricingBranchDraft): string {
  if (path === 'context') return draft.context.type === 'range' ? 'context.min'
    : draft.context.type === 'all' ? 'context.type' : 'context.threshold'
  if (path === 'period') return draft.period.type === 'window' ? 'period.start' : 'period.type'
  return path
}

// 分支仅编辑本地子草稿；返回或取消不会改动模型配置。
export function ModelPricingBranchEditor({ formId, initialDraft, otherBranches, mode, pricingStyle, tieredEnabled, timezone, locked = false, initialErrors = {}, initialConflictBranchIds = [], onCancel, onSave }: ModelPricingBranchEditorProps) {
  const { t } = useTranslation()
  const tierLabels = cacheWriteTierLabels(pricingStyle)
  const formRef = useRef<HTMLFormElement | null>(null)
  const focusPath = useRef(Object.keys(initialErrors)[0] ?? '')
  const [draft, setDraft] = useState(initialDraft)
  const [errors, setErrors] = useState<FieldErrors>(initialErrors)
  const [conflictIds, setConflictIds] = useState<string[]>(initialConflictBranchIds)
  const [shakeAttempt, setShakeAttempt] = useState(Object.keys(initialErrors).length ? 1 : 0)

  useEffect(() => {
    if (!focusPath.current) return
    const path = visibleErrorPath(focusPath.current, draft)
    focusPath.current = ''
    const target = [...(formRef.current?.querySelectorAll<HTMLElement>('[data-pricing-field]') ?? [])]
      .find((element) => element.dataset.pricingField === path)
    target?.focus()
  }, [draft, errors, shakeAttempt])

  const edit = (path: string, value: string) => {
    setDraft((current) => {
      if (path === 'name') return { ...current, name: value }
      if (path === 'days') return { ...current, days: value as PricingBranchDraft['days'] }
      const [group, key] = path.split('.') as ['context' | 'period' | 'prices', string]
      return { ...current, [group]: { ...current[group], [key]: value } }
    })
    setErrors((current) => {
      const next = { ...current }
      delete next[path]
      if (path === 'days' || path.startsWith('period.')) delete next['period.end']
      delete next[path.split('.')[0]]
      return next
    })
    setConflictIds([])
  }

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (locked) return
    const checked = validatePricingBranchDraft(draft, otherBranches, tieredEnabled)
    if (!checked.branch) {
      setErrors(checked.errors)
      setConflictIds(checked.conflictBranchIds)
      setShakeAttempt((attempt) => attempt + 1)
      focusPath.current = Object.keys(checked.errors)[0] ?? ''
      return
    }
    onSave(draft, checked.branch)
  }

  const field = (path: string, label: string, value: string, inputType = 'text', duration?: CacheWriteDurationLabel) => {
    const error = errors[path] ?? (path.startsWith('context.') ? errors.context : path.startsWith('period.') ? errors.period : undefined)
    const errorText = error
      ? t(`usage_stats.pricing_settings_error_${['required', 'invalid', 'conflict'].includes(error) ? error : 'invalid'}`)
      : undefined
    const shake = error && shakeAttempt ? (shakeAttempt % 2 ? 'odd' : 'even') : undefined
    const shakeClass = shake === 'odd' ? styles.shakeOdd : shake === 'even' ? styles.shakeEven : undefined
    const fieldId = `${formId}-${path.replace(/[^a-z0-9]/gi, '-')}`

    if (inputType === 'time') {
      return <FormField
        key={path}
        as="group"
        id={fieldId}
        className={styles.field}
        label={label}
        labelClassName={styles.fieldLabel}
        error={errorText}
        srOnlyError
        data-shake={shake}
      >
        {({ describedBy }) => <div className={styles.clockFields}>
          <Select
            value={value.split(':')[0] ?? ''}
            disabled={locked}
            ariaLabel={`${label} · HH`}
            dataAttributes={{ 'data-pricing-field': path }}
            ariaInvalid={Boolean(error)}
            ariaDescribedBy={describedBy}
            triggerClassName={shakeClass}
            options={Array.from({ length: 24 }, (_, hour) => { const text = String(hour).padStart(2, '0'); return { value: text, label: text } })}
            onChange={(hour) => edit(path, `${hour}:${value.split(':')[1] || '00'}`)}
          />
          <span aria-hidden="true">:</span>
          <Select
            value={value.split(':')[1] ?? ''}
            disabled={locked}
            ariaLabel={`${label} · mm`}
            dataAttributes={{ 'data-pricing-minute': path }}
            ariaInvalid={Boolean(error)}
            ariaDescribedBy={describedBy}
            triggerClassName={shakeClass}
            options={Array.from({ length: 60 }, (_, minute) => { const text = String(minute).padStart(2, '0'); return { value: text, label: text } })}
            onChange={(minute) => edit(path, `${value.split(':')[0] || '00'}:${minute}`)}
          />
        </div>}
      </FormField>
    }

    return <FormField
      key={path}
      as="label"
      id={fieldId}
      className={styles.field}
      label={<PricingFieldHeading label={label} duration={duration} />}
      labelClassName={styles.fieldLabel}
      error={errorText}
      srOnlyError
      data-shake={shake}
    >
      <Input
        type={inputType}
        min={inputType === 'number' ? 0 : undefined}
        step={inputType === 'number' ? (path.startsWith('context.') ? 1 : 'any') : undefined}
        value={value}
        onChange={(event) => edit(path, event.target.value)}
        disabled={locked}
        data-pricing-field={path}
        invalid={Boolean(error)}
        className={shakeClass}
      />
    </FormField>
  }

  const select = (path: 'context.type' | 'period.type', label: string, value: string, options: Array<[string, string]>) => {
    const error = errors[path] ?? errors[path.split('.')[0]]
    const errorText = error
      ? t(`usage_stats.pricing_settings_error_${error === 'conflict' ? 'conflict' : 'invalid'}`)
      : undefined
    const shake = error && shakeAttempt ? (shakeAttempt % 2 ? 'odd' : 'even') : undefined
    const shakeClass = shake === 'odd' ? styles.shakeOdd : shake === 'even' ? styles.shakeEven : undefined
    return <FormField
      as="div"
      id={`${formId}-${path.replace('.', '-')}`}
      className={styles.field}
      label={label}
      labelClassName={styles.fieldLabel}
      error={errorText}
      srOnlyError
      data-shake={shake}
    >
      <Select
        value={value}
        disabled={locked}
        onChange={(nextValue) => edit(path, nextValue)}
        dataAttributes={{ 'data-pricing-field': path }}
        ariaInvalid={Boolean(error)}
        triggerClassName={shakeClass}
        options={options.map(([optValue, optLabel]) => ({ value: optValue, label: optLabel }))}
      />
    </FormField>
  }

  const conflictNames = conflictIds.filter((id) => id !== draft.id)
    .map((id) => otherBranches.find((branch) => branch.id === id)?.name ?? id)

  return <section className={styles.branchEditor} data-pricing-branch-editor>
    <div className={styles.branchEditorHeading}>
      <Button type="button" variant="ghost" appearance="action" className={styles.actionButton} aria-label={t('usage_stats.pricing_settings_back_to_model')} onClick={onCancel}>←</Button>
      <h3>{t(`usage_stats.pricing_settings_${mode}_branch_title`)}</h3>
    </div>
    <form id={formId} ref={formRef} noValidate onSubmit={submit} className={styles.branchEditorForm}>
      {field('name', t('usage_stats.pricing_settings_branch_name'), draft.name)}
      <div className={styles.branchEditorGrid}>
        <fieldset className={styles.branchEditorSection}>
          <legend>{t('usage_stats.pricing_settings_branch_match')}</legend>
          {select('context.type', t('usage_stats.pricing_settings_branch_context'), draft.context.type, [
            ['all', t('usage_stats.pricing_settings_context_all')],
            ['gt', t('usage_stats.pricing_settings_context_gt')],
            ['lte', t('usage_stats.pricing_settings_context_lte')],
            ['range', t('usage_stats.pricing_settings_context_range')],
          ])}
          {(draft.context.type === 'gt' || draft.context.type === 'lte')
            ? field('context.threshold', t('usage_stats.pricing_settings_branch_threshold'), draft.context.threshold, 'number') : null}
          {draft.context.type === 'range' ? <div className={styles.branchEditorPair}>
            {field('context.min', t('usage_stats.pricing_settings_branch_min'), draft.context.min, 'number')}
            {field('context.max', t('usage_stats.pricing_settings_branch_max'), draft.context.max, 'number')}
          </div> : null}
          <div className={styles.daysField}>
            <span id={`${formId}-days-label`}>{t('usage_stats.pricing_settings_branch_days')}</span>
            <PillSwitcher
              variant="text"
              ariaLabelledBy={`${formId}-days-label`}
              className={styles.daysSwitcher}
              value={draft.days}
              onChange={(days) => edit('days', days)}
              options={(['all', 'weekday', 'weekend'] as const).map((days) => ({
                value: days,
                label: t(`usage_stats.pricing_settings_days_${days}`),
                disabled: locked,
                ariaInvalid: Boolean(errors.days),
                dataAttributes: { 'data-pricing-field': 'days' },
              }))}
            />
            <p className={styles.hint}>{t('usage_stats.pricing_settings_days_hint')}</p>
          </div>
          {select('period.type', t('usage_stats.pricing_settings_branch_period', { timezone: timezone ? ` · ${timezone}` : '' }), draft.period.type, [
            ['all', t('usage_stats.pricing_settings_period_all')],
            ['window', t('usage_stats.pricing_settings_period_window')],
          ])}
          {draft.period.type === 'window' ? <div className={styles.branchEditorPair}>
            {field('period.start', t('usage_stats.pricing_settings_branch_start'), draft.period.start, 'time')}
            {field('period.end', t('usage_stats.pricing_settings_branch_end'), draft.period.end, 'time')}
          </div> : null}
          {errors['period.end'] === 'cross_day' ? <InlineNotice variant="danger" role="alert">
            {t('usage_stats.pricing_settings_error_cross_day')}
          </InlineNotice> : null}
        </fieldset>
        <fieldset className={styles.branchEditorSection}>
          <legend>{t('usage_stats.pricing_settings_branch_prices')}</legend>
          <div className={`${styles.branchPriceGrid} ${tieredEnabled ? styles.tieredBranchPriceGrid : ''}`}>
            {priceKeys.map((key) => field(`prices.${key}`, t(`usage_stats.pricing_settings_${key}`), draft.prices[key], 'number', key === 'cache_write' && tieredEnabled ? tierLabels.short : undefined))}
            {tieredEnabled ? field('prices.cache_write_long', t('usage_stats.pricing_settings_cache_write'), draft.prices.cache_write_long ?? '', 'number', tierLabels.long) : null}
          </div>
        </fieldset>
      </div>
      <p className={styles.hint}>{t('usage_stats.pricing_settings_branch_hint')}</p>
      {Object.values(errors).includes('default_conflict') ? <InlineNotice variant="danger" role="alert">{t('usage_stats.pricing_settings_error_default_conflict')}</InlineNotice> : null}
      {conflictNames.length ? <InlineNotice variant="danger" role="alert">
        {t('usage_stats.pricing_settings_branch_conflict_with', { names: conflictNames.join(' / ') })}
      </InlineNotice> : null}

    </form>
  </section>
}
