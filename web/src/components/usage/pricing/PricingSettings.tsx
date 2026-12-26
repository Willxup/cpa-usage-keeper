import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useScrollBoundaryContainment } from '@/hooks/useScrollBoundaryContainment'
import { CountBadge } from '@/components/ui/Badge'
import { Button } from '@/components/ui/Button'
import { ConfirmModal } from '@/components/ui/ConfirmModal'
import { EmptyState } from '@/components/ui/EmptyState'
import { IconButton } from '@/components/ui/IconButton'
import { InlineNotice } from '@/components/ui/InlineNotice'
import { SearchInput } from '@/components/ui/SearchInput'
import { IconHistory, IconPlus, IconRefreshCw, IconTrash2 } from '@/components/ui/icons'
import type { UseModelPricingDataReturn } from '@/components/usage/hooks/useModelPricingData'
import { ApiError } from '@/lib/api'
import type { ModelPricingConfig, PricingRecalculationTask } from '@/lib/types'
import type { RequiredPriceKey } from './pricingBranchDraft'
import { CompletePricingSyncModal } from './CompletePricingSyncModal'
import { ModelPricingEditor } from './ModelPricingEditor'
import { PricingRecalculationModal } from './PricingRecalculationModal'
import { PricingRuleCounts } from './PricingRuleCounts'
import { usePricingRecalculation } from './usePricingRecalculation'
import styles from './PricingSettings.module.scss'

const priceKeys: RequiredPriceKey[] = ['input', 'output', 'cache_read', 'cache_write']
// 去掉渠道前缀后的模型名，复制时用来把同一模型的其他渠道排在前面。
const baseModelName = (model: string): string => model.slice(model.lastIndexOf('/') + 1).toLowerCase()
const displayPrice = (value: number | null | undefined): string => value == null ? '—' : `$${value}`

export interface PricingSettingsProps {
  pricing: UseModelPricingDataReturn
  enabled?: boolean
  onAuthRequired?: () => void
  timezone?: string
  onRecalculationSettled?: (task: PricingRecalculationTask) => void
}

export interface PricingSettingsHandle {
  refresh: () => Promise<void>
}

// 完整模型配置列表负责添加、复制、编辑与删除；写成功后重读配置，不改写历史费用。
export const PricingSettings = forwardRef<PricingSettingsHandle, PricingSettingsProps>(function PricingSettings(
  { pricing, enabled = true, onAuthRequired, timezone, onRecalculationSettled }: PricingSettingsProps,
  ref,
) {
  const { t } = useTranslation()
  const recalculation = usePricingRecalculation({ enabled, onAuthRequired, onSettled: (task) => {
    // 本页观测终态后实际重读当前价格列表；额度的旧本地响应由外层页面一并退休。
    void pricing.loadPricing()
    onRecalculationSettled?.(task)
  } })
  const { loadPricing } = pricing
  const { refreshCurrent } = recalculation
  // 顶部“刷新”沿用页面唯一动作，同时重读价格快照及别页可能启动的当前任务。
  useImperativeHandle(ref, () => ({
    refresh: async () => { await Promise.all([loadPricing(), refreshCurrent()]) },
  }), [loadPricing, refreshCurrent])
  const recalculationRunning = recalculation.task?.status === 'running'
  const pricingLocked = !enabled || recalculationRunning || Boolean(recalculation.connectionError) ||
    (recalculation.loading && !recalculation.task)
  const [editorConfig, setEditorConfig] = useState<ModelPricingConfig | null>(null)
  const [copySource, setCopySource] = useState<ModelPricingConfig | null>(null)
  const [editorOpen, setEditorOpen] = useState(false)
  const [editorKey, setEditorKey] = useState(0)
  const [deleteTarget, setDeleteTarget] = useState<ModelPricingConfig | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [notice, setNotice] = useState('')
  const [syncOpen, setSyncOpen] = useState(false)
  const [recalculationOpen, setRecalculationOpen] = useState(false)
  const [search, setSearch] = useState('')
  const listViewport = useRef<HTMLDivElement>(null)
  const searchInput = useRef<HTMLInputElement>(null)

  // 接口返回完整配置；搜索只过滤显示，不影响总数、同步、重算或新增候选。
  const filteredModels = useMemo(() => {
    const query = search.trim().toLowerCase()
    return pricing.models.filter((config) => config.model.toLowerCase().includes(query))
  }, [pricing.models, search])
  useScrollBoundaryContainment(listViewport, filteredModels.length > 0)
  const updateSearch = (value: string) => {
    setSearch(value)
    if (listViewport.current) listViewport.current.scrollTop = 0
  }

  // 新增入口只列尚未配置的模型；编辑始终保留完整的现有配置。
  const availableModels = useMemo(() => {
    const saved = new Set(pricing.models.map((config) => config.model))
    return pricing.modelOptions.filter((model) => !saved.has(model))
  }, [pricing.modelOptions, pricing.models])
  const addDisabled = pricingLocked || !availableModels.length || pricing.loading
  const editorModelOptions = useMemo(() => {
    if (!copySource) return availableModels
    const sourceName = baseModelName(copySource.model)
    const isSameModel = (model: string) => baseModelName(model) === sourceName
    return [...availableModels.filter(isSameModel), ...availableModels.filter((model) => !isSameModel(model))]
  }, [availableModels, copySource])

  // 每次打开创建独立草稿，取消不改变服务端配置；复制即以来源配置预填的新增。
  const openEditor = (config: ModelPricingConfig | null, source: ModelPricingConfig | null = null) => {
    setEditorConfig(config)
    setCopySource(source)
    setEditorKey((key) => key + 1)
    setNotice('')
    setEditorOpen(true)
  }

  const saveModel = async (config: ModelPricingConfig) => {
    if (pricingLocked) throw new Error(t('usage_stats.pricing_recalculation_busy'))
    // 写入成功与随后列表刷新失败分开呈现，避免把已保存操作误报为失败。
    try {
      const outcome = await pricing.saveModel(config)
      setNotice(outcome.refreshed ? t('usage_stats.pricing_settings_saved') : t('usage_stats.pricing_settings_saved_refresh_failed'))
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'pricing_busy') void recalculation.refreshCurrent()
      throw failure
    }
  }

  // 确认后删除当前配置；失败保留确认框，已提交但刷新失败单独告知。
  const deleteModel = async () => {
    if (!deleteTarget || deleting || pricingLocked) return
    setDeleting(true)
    setDeleteError('')
    try {
      const outcome = await pricing.deleteModel(deleteTarget.model)
      setDeleteTarget(null)
      setNotice(outcome.refreshed ? t('usage_stats.pricing_settings_deleted') : t('usage_stats.pricing_settings_saved_refresh_failed'))
    } catch (failure) {
      if (failure instanceof ApiError && failure.code === 'pricing_busy') void recalculation.refreshCurrent()
      setDeleteError(failure instanceof Error ? failure.message : t('usage_stats.pricing_settings_delete_failed'))
    } finally {
      setDeleting(false)
    }
  }

  return <section className={styles.settings} aria-label={t('usage_stats.model_price_settings_title')}>
    <div className={styles.listHeader}>
      <div className={styles.titleGroup}>
        <h2>{t('usage_stats.model_price_settings_title')}</h2>
        <CountBadge>{pricing.models.length}</CountBadge>
      </div>
      <div className={styles.headerActions}>
        <Button type="button" variant="secondary" appearance="action" className={styles.actionButton} disabled={pricingLocked || pricing.loading || Boolean(pricing.error)}
          onClick={() => { setNotice(''); setSyncOpen(true) }}><IconRefreshCw size={16} />{t('usage_stats.pricing_settings_sync_title')}</Button>
        <Button type="button" variant="secondary" appearance="action" className={styles.actionButton} disabled={pricingLocked || pricing.loading || Boolean(pricing.error) || pricing.configRevision === null}
          onClick={() => { setNotice(''); setRecalculationOpen(true) }}><IconHistory size={16} />{t('usage_stats.pricing_recalculation_title')}</Button>
        <Button type="button" appearance="action" className={styles.actionButton} disabled={addDisabled}
          onClick={() => openEditor(null)}><IconPlus size={16} />{t('usage_stats.pricing_settings_add')}</Button>
      </div>
    </div>
    {recalculationRunning && recalculation.task ? <InlineNotice
      variant="info"
      role="status"
      className={styles.recalculationBanner}
      action={<Button type="button" variant="secondary" appearance="action" className={styles.actionButton} onClick={() => setRecalculationOpen(true)}>
        {t('usage_stats.pricing_recalculation_view_progress')}</Button>}
    >
      {t(`usage_stats.pricing_recalculation_${recalculation.task.status === 'running' ? recalculation.task.stage : recalculation.task.status}`)}
      {recalculation.task.status === 'running' && recalculation.task.stage === 'events' && recalculation.task.total_count && recalculation.task.total_count > 0
        ? ` · ${Math.min(100, Math.round(recalculation.task.processed_count / recalculation.task.total_count * 100))}%` : ''}
    </InlineNotice> : null}
    {recalculation.connectionError ? <InlineNotice
      variant="warning"
      role="status"
      className={styles.listNotice}
      action={<Button type="button" variant="secondary" appearance="action" className={styles.actionButton} onClick={() => void recalculation.refreshCurrent()}>{t('common.retry')}</Button>}
    >
      {t('usage_stats.pricing_recalculation_connection_lost')}
    </InlineNotice> : null}
    <div className={styles.listLabel}>
      <SearchInput ref={searchInput} value={search} placeholder={t('usage_stats.pricing_settings_search')} onChange={updateSearch} />
      <span className={styles.priceUnit}>{t('usage_stats.pricing_settings_price_unit')}</span>
    </div>
    {pricing.error ? <InlineNotice
      variant="danger"
      role="status"
      className={styles.listNotice}
      action={<Button type="button" variant="secondary" appearance="action" className={styles.actionButton} onClick={() => void pricing.loadPricing()}>{t('common.retry')}</Button>}
    >
      {pricing.error}
    </InlineNotice> : null}
    {pricing.loading && !pricing.models.length ? <EmptyState variant="plain" compact className={styles.emptyState} title={t('common.loading')} />
      : filteredModels.length ? <div ref={listViewport} className={styles.modelList}>
        {filteredModels.map((config) => <article className={styles.modelCard} key={config.model}>
          <div className={styles.modelName}>
            <strong>{config.model}</strong>
            <span>{t(`usage_stats.model_price_style_${config.pricing_style}`)}</span>
          </div>
          <div className={styles.modelPrices}>
            {priceKeys.map((key) => <div key={key}>
              <span>{t(`usage_stats.pricing_settings_${key}`)}</span>
              <strong>{key === 'cache_write' && Boolean(config.cache_write_default_tier)
                ? `${displayPrice(config.base_prices.cache_write)} / ${displayPrice(config.base_prices.cache_write_long)}`
                : displayPrice(config.base_prices[key])}</strong>
            </div>)}
          </div>
          <div className={styles.modelMeta}>
            <strong>{t('usage_stats.pricing_settings_model_multiplier')} ×{config.model_multiplier}</strong>
            <PricingRuleCounts branches={config.branches.length} conditions={config.conditional_multipliers.length} />
          </div>
          <div className={styles.modelActions}>
            <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.modelActionButton}`} disabled={pricingLocked} onClick={() => openEditor(config)}>{t('common.edit')}</Button>
            <Button type="button" variant="secondary" appearance="action" className={`${styles.actionButton} ${styles.modelActionButton}`} disabled={addDisabled}
              aria-label={t('usage_stats.pricing_settings_copy_title', { model: config.model })} onClick={() => openEditor(null, config)}>{t('usage_stats.pricing_settings_copy')}</Button>
            <IconButton type="button" variant="danger" ariaLabel={`${t('common.delete')} ${config.model}`}
              disabled={pricingLocked}
              className={styles.iconDelete} onClick={() => { setDeleteError(''); setDeleteTarget(config) }}><IconTrash2 size={16} /></IconButton>
          </div>
        </article>)}
      </div> : pricing.models.length ? <EmptyState
        variant="plain"
        compact
        className={styles.emptyState}
        title={t('usage_stats.models_no_matches')}
        action={<Button type="button" variant="secondary" appearance="action" className={styles.actionButton} onClick={() => { updateSearch(''); searchInput.current?.focus() }}>{t('usage_stats.models_clear_filters')}</Button>}
      /> : <EmptyState variant="plain" compact className={styles.emptyState} title={t('usage_stats.model_price_empty')} />}

    {notice ? <p className={styles.notice} role="status">{notice}</p> : null}
    {recalculation.task?.status === 'failed' ? <InlineNotice variant="danger" role="alert" className={styles.listNotice}>
      {recalculation.task.error?.message || t('usage_stats.pricing_recalculation_failed')}
      {' '}{t('usage_stats.pricing_recalculation_partial_kept')}
    </InlineNotice> : null}

    {editorKey > 0 ? <ModelPricingEditor key={editorKey} open={editorOpen} initialConfig={editorConfig} copySource={copySource}
      modelOptions={editorModelOptions} timezone={timezone} locked={pricingLocked} onClose={() => setEditorOpen(false)} onSave={saveModel} /> : null}
    <CompletePricingSyncModal open={syncOpen} models={pricing.models} locked={pricingLocked} onClose={() => setSyncOpen(false)}
      onRefreshPricing={pricing.refreshAfterMutation} onNotice={setNotice} onAuthRequired={onAuthRequired}
      onPricingBusy={() => void recalculation.refreshCurrent()} />
    <PricingRecalculationModal open={recalculationOpen} models={pricing.models} configRevision={pricing.configRevision}
      task={recalculation.task} starting={recalculation.starting} error={recalculation.error}
      errorCode={recalculation.errorCode} connectionError={recalculation.connectionError}
      onStart={recalculation.start} onRefreshCurrent={recalculation.refreshCurrent} onReloadPricing={pricing.loadPricing}
      onClose={() => setRecalculationOpen(false)} onAuthRequired={onAuthRequired} />
    <ConfirmModal
      open={deleteTarget !== null}
      title={t('usage_stats.pricing_settings_delete_title')}
      description={deleteTarget ? t('usage_stats.pricing_settings_delete_body', { model: deleteTarget.model }) : undefined}
      cancelText={t('common.cancel')}
      confirmText={t('common.delete')}
      confirmVariant="danger"
      confirmDisabled={pricingLocked}
      loading={deleting}
      onClose={() => { if (!deleting) setDeleteTarget(null) }}
      onConfirm={deleteModel}
    >
      {deleteError ? <InlineNotice variant="danger" role="alert" className={styles.listNotice}>{deleteError}</InlineNotice> : null}
    </ConfirmModal>
  </section>
})
