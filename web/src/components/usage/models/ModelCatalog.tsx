import { forwardRef, useImperativeHandle, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ProviderBrandIcon } from '@/components/ProviderBrandIcon'
import { Button } from '@/components/ui/Button'
import { FilterPillBar } from '@/components/ui/FilterPillBar'
import { LoadState } from '@/components/ui/LoadState'
import { SearchInput } from '@/components/ui/SearchInput'
import { IconCopy, IconFilterAll, IconSearch } from '@/components/ui/icons'
import { notify } from '@/stores'
import { copyTextToClipboard } from '@/utils/clipboard'
import { loadModelProviderFilter, modelProviderFromFilter, modelProviderLabel, persistModelProviderFilter, type ModelProvider } from './modelCatalogUtils'
import type { ModelCatalogData } from './useModelCatalogData'
import styles from './ModelCatalog.module.scss'

export interface ModelCatalogHandle { refresh: () => Promise<void> }

export const ModelCatalog = forwardRef<ModelCatalogHandle, { catalog: ModelCatalogData }>(function ModelCatalog({ catalog }, ref) {
  const { t } = useTranslation()
  const { models, loading, loaded, error, refresh } = catalog
  const [provider, setProvider] = useState(loadModelProviderFilter)
  const [search, setSearch] = useState('')
  const listViewport = useRef<HTMLDivElement | null>(null)
  const searchInput = useRef<HTMLInputElement>(null)

  useImperativeHandle(ref, () => ({ refresh }), [refresh])

  const providers = useMemo(() => {
    const groups = new Map<string, ModelProvider & { label: string; count: number }>()
    for (const model of models) {
      if (!model.provider.brand) continue
      const existing = groups.get(model.provider.key)
      groups.set(model.provider.key, { ...model.provider, label: modelProviderLabel(model.provider, t), count: (existing?.count ?? 0) + 1 })
    }
    // 有图标的筛选暂时没有结果也保留选择；无图标的模型只计入 All。
    const selected = modelProviderFromFilter(provider)
    if (selected && !groups.has(selected.key)) groups.set(selected.key, { ...selected, label: modelProviderLabel(selected, t), count: 0 })
    return [...groups.values()].sort((a, b) => a.label.localeCompare(b.label))
  }, [models, provider, t])
  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase()
    // 品牌标识也参与搜索，按原 owner 写法（如 doubaowork）仍能找到改用品牌名展示的模型。
    return models.filter((model) => (provider === 'all' || model.provider.key === provider) &&
      (!query || `${model.id} ${model.provider.brand ? `${modelProviderLabel(model.provider, t)} ${model.provider.brand.id}` : ''}`.toLowerCase().includes(query)))
  }, [models, provider, search, t])
  const resetScroll = () => { if (listViewport.current) listViewport.current.scrollTop = 0 }
  const selectProvider = (value: string) => { setProvider(value); persistModelProviderFilter(value); resetScroll() }
  const copy = async (id: string) => {
    try { await copyTextToClipboard(id); notify.success(t('usage_stats.models_copied'), { key: 'copy-model' }) }
    catch { notify.error(t('usage_stats.models_copy_failed'), { key: 'copy-model' }) }
  }

  const filterOptions = useMemo(
    () =>
      [{ key: 'all', label: t('usage_stats.models_all'), count: models.length }, ...providers].map((item) => ({
        key: item.key,
        label: item.label,
        count: loaded ? item.count : undefined,
        icon: item.key === 'all'
          ? <IconFilterAll size={30} />
          : 'brand' in item && item.brand
            ? <ProviderBrandIcon brand={item.brand} size="100%" />
            : undefined,
      })),
    [loaded, models.length, providers, t],
  )

  return <section className={styles.catalog} aria-label={t('usage_stats.models_catalog_title')}>
    <h2 className={styles.title}>{t('usage_stats.models_catalog_title')}</h2>
    <FilterPillBar
      ariaLabel={t('usage_stats.models_filter_label')}
      options={filterOptions}
      value={provider}
      onChange={selectProvider}
    />
    <div className={styles.tools}>
      <SearchInput ref={searchInput} value={search} placeholder={t('usage_stats.models_search')}
        onChange={(value) => { setSearch(value); resetScroll() }} />
    </div>
    <div ref={listViewport} className={styles.listViewport} aria-busy={loading}
      role="region" aria-label={t('usage_stats.models_list_label')} tabIndex={0}>
      {error && !loaded ? <LoadState failure={t('usage_stats.models_load_failed')} />
      : loading && !loaded ? <div className={styles.grid} aria-label={t('common.loading')}>
        {Array.from({ length: 12 }, (_, index) => <div key={index} className={styles.skeleton} />)}
      </div> : filtered.length ? <div className={styles.grid}>
        {filtered.map((model) => <article key={model.id} className={styles.model}>
          <div className={styles.modelTop}>
            {model.provider.brand ? <ProviderBrandIcon brand={model.provider.brand} size={28} />
              : <span className={styles.unknownIcon} aria-hidden="true">{model.provider.owner?.slice(0, 1).toUpperCase() || '?'}</span>}
            <span className={styles.owner}>{modelProviderLabel(model.provider, t)}</span>
            <button type="button" className={styles.copy} aria-label={t('usage_stats.models_copy', { model: model.id })}
              title={t('usage_stats.models_copy', { model: model.id })} onClick={() => void copy(model.id)}><IconCopy size={16} /></button>
          </div>
          <h3 title={model.id}>{model.id}</h3>
        </article>)}
      </div> : <div className={styles.empty}>
        <IconSearch size={26} />
        <strong>{t(models.length ? 'usage_stats.models_no_matches' : 'usage_stats.models_empty')}</strong>
        <span>{t('usage_stats.models_empty_hint')}</span>
        {provider !== 'all' || search ? <Button variant="secondary" appearance="action" onClick={() => { selectProvider('all'); setSearch(''); searchInput.current?.focus() }}>{t('usage_stats.models_clear_filters')}</Button> : null}
      </div>}
    </div>
  </section>
})
