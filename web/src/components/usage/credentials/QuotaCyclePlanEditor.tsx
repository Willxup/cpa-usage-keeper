import { createContext, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { notify } from '@/stores'
import { IconCheck, IconChevronDown, IconRefreshCw } from '@/components/ui/icons'
import { useAnchorPosition } from '@/hooks/useAnchorPosition'
import { ApiError, setQuotaCyclePlan } from '@/lib/api'
import type { CodexQuotaHistoryCycle, CodexQuotaHistoryResponse, QuotaCyclePlan } from '@/lib/types'
import { resolveSubscriptionBadge, SubscriptionBadge } from '../shared/SubscriptionBadge'
import styles from './QuotaCyclePlanEditor.module.scss'

type Target = { cycle: CodexQuotaHistoryCycle; trigger: HTMLButtonElement }
type Edit = { value: QuotaCyclePlan; saving?: boolean }
type Undo = Target & { previous: string | null }
const noEdits: Record<number, Edit> = {}

const Editor = createContext<{
  provider: string
  readOnly: boolean
  menuId: string
  openId?: number
  disabled: boolean
  edits: Record<number, Edit>
  undoId?: number
  toggle: (target: Target) => void
  undo: () => void
} | null>(null)

// 以账号和窗口为界共用一个菜单、一步撤销。仅更新套餐，不替换图表和明细使用的历史对象。
export function QuotaCyclePlanEditor({ authIndex, history, disabled, readOnly, onAuthRequired, children }: {
  authIndex: string
  history: CodexQuotaHistoryResponse
  disabled: boolean
  readOnly: boolean
  onAuthRequired?: () => void
  children: ReactNode
}) {
  const { t } = useTranslation()
  const menuId = useId()
  const [active, setActive] = useState<Target | null>(null)
  const [lastEdit, setLastEdit] = useState<Undo | null>(null)
  const [edits, setEdits] = useState(noEdits)
  const requests = useRef<AbortController | null>(null)
  const { provider, subscription_plan_options: options } = history

  // 同窗口重新拉取后，以新响应为准，仅清掉旧列表的编辑状态，保留展开的明细。
  useEffect(() => {
    setActive(null)
    setLastEdit(null)
    setEdits(noEdits)
    return () => {
      requests.current?.abort()
      requests.current = null
    }
  }, [history])

  const save = useCallback(async (target: Target, next: string | null, undo = false) => {
    const { cycle, trigger } = target
    const id = cycle.id
    if (disabled || edits[id]?.saving) return
    setActive(null)
    trigger.focus({ preventScroll: true })
    const before = edits[id]?.value ?? cycle.subscription_plan
    if (!undo && next !== null && before.plan === next) return
    const update = (edit: Edit) => setEdits(previous => ({ ...previous, [id]: edit }))
    const { signal } = requests.current ??= new AbortController()
    update({ value: before, saving: true })
    notify.dismiss('quota-cycle-plan')
    try {
      const value = await setQuotaCyclePlan(authIndex, id, next, signal)
      if (signal.aborted) return
      update({ value })
      // 撤销回到上一步的人工值，恢复自动则始终写入 null。
      setLastEdit(undo ? null : { ...target, previous: before.overridden ? before.plan : null })
    } catch (error) {
      if (signal.aborted) return
      if (error instanceof ApiError && error.status === 401) onAuthRequired?.()
      else notify.error(t('usage_stats.credentials_quota_history_plan_failed'), { key: 'quota-cycle-plan' })
      update({ value: before })
    }
  }, [authIndex, disabled, edits, onAuthRequired, t])

  const undo = useCallback(() => {
    if (lastEdit) void save(lastEdit, lastEdit.previous, true)
  }, [lastEdit, save])
  useEffect(() => {
    if (!lastEdit || disabled) return
    const handleKey = (event: globalThis.KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'z') return
      const target = event.target
      if (!(target instanceof Element) || target.closest('input, textarea, select, [contenteditable]')) return
      if (!lastEdit.trigger.closest('[data-codex-quota-history-panel]')?.contains(target) && !document.getElementById(menuId)?.contains(target)) return
      event.preventDefault()
      undo()
    }
    document.addEventListener('keydown', handleKey)
    return () => document.removeEventListener('keydown', handleKey)
  }, [lastEdit, disabled, menuId, undo])

  const toggle = useCallback((target: Target) => {
    setActive(previous => previous?.cycle.id === target.cycle.id ? null : target)
  }, [])
  if (!options?.length) return children
  return (
    <Editor.Provider value={{ provider, readOnly, menuId, openId: active?.cycle.id, disabled, edits, undoId: lastEdit?.cycle.id, toggle, undo }}>
      {children}
      {active && !disabled && (
        <PlanMenu key={active.cycle.id} id={menuId} trigger={active.trigger} provider={provider} options={options}
          value={edits[active.cycle.id]?.value ?? active.cycle.subscription_plan}
          onClose={() => setActive(null)} onChoose={plan => void save(active, plan)} />
      )}
    </Editor.Provider>
  )
}

export function QuotaCyclePlanButton({ cycle }: { cycle: CodexQuotaHistoryCycle }) {
  const editor = useContext(Editor)
  if (!editor) return null
  if (editor.readOnly) {
    const { plan, mixed, overridden } = cycle.subscription_plan
    return <span className={styles.control}><PlanBadge provider={editor.provider} plan={plan} mixed={mixed && !overridden} /></span>
  }
  // 切换菜单只重绘相关行，避免反复生成 90 天的所有按钮信息。
  return <PlanControl cycle={cycle} provider={editor.provider} menuId={editor.menuId}
    edit={editor.edits[cycle.id]} open={editor.openId === cycle.id} locked={editor.disabled}
    toggle={editor.toggle} undo={editor.undoId === cycle.id ? editor.undo : undefined} />
}

const PlanControl = memo(function PlanControl({ cycle, provider, menuId, edit, open, locked, toggle, undo }: {
  cycle: CodexQuotaHistoryCycle
  provider: string
  menuId: string
  edit?: Edit
  open: boolean
  locked: boolean
  toggle: (target: Target) => void
  undo?: () => void
}) {
  const { t } = useTranslation()
  const value = edit?.value ?? cycle.subscription_plan
  const disabled = locked || edit?.saving
  return (
    <span className={styles.control} onClick={event => event.stopPropagation()}>
      <button type="button" className={styles.trigger} aria-haspopup="menu" aria-expanded={open}
        aria-controls={open ? menuId : undefined} aria-disabled={disabled} aria-busy={edit?.saving}
        onClick={event => { if (!disabled) toggle({ cycle, trigger: event.currentTarget }) }}
        onKeyDown={event => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
          event.preventDefault()
          if (!disabled && !open) toggle({ cycle, trigger: event.currentTarget })
        }}>
        <span className={styles.srOnly}>{t('usage_stats.credentials_quota_history_plan_edit')}</span>
        <PlanBadge provider={provider} plan={value.plan} mixed={value.mixed && !value.overridden} />
        <IconChevronDown size={12} aria-hidden="true" />
      </button>
      {undo && (
        <button type="button" className={styles.undo} aria-disabled={disabled} onClick={undo}>
          <span aria-hidden="true">↶</span> {t('usage_stats.credentials_quota_history_plan_undo')}
        </button>
      )}
    </span>
  )
})

// 复用账号的颜色和名称，历史中的 Claude 倍率写全。显示名永不参与提交。
const PlanBadge = memo(function PlanBadge({ provider, plan, mixed }: { provider: string; plan: string | null; mixed?: boolean }) {
  const { t } = useTranslation()
  if (mixed) return <span className={styles.mixed}>{t('usage_stats.credentials_quota_history_plan_mixed')}</span>
  const model = plan && resolveSubscriptionBadge({ provider, plan })
  if (!model) return <span className={styles.unmarked}>{plan || t('usage_stats.credentials_quota_history_plan_unmarked')}</span>
  if (model.kind === 'claude-max5x' || model.kind === 'claude-max20x') {
    const labelKey = model.kind === 'claude-max5x' ? 'usage_stats.credentials_quota_history_plan_claude_max_5x' : 'usage_stats.credentials_quota_history_plan_claude_max_20x'
    return <SubscriptionBadge model={{ ...model, labelKey }} />
  }
  return <SubscriptionBadge model={model} />
})

function PlanMenu({ id, trigger, provider, options, value, onClose, onChoose }: {
  id: string
  trigger: HTMLButtonElement
  provider: string
  options: string[]
  value: QuotaCyclePlan
  onClose: () => void
  onChoose: (plan: string | null) => void
}) {
  const { t } = useTranslation()
  const menu = useRef<HTMLDivElement>(null)
  const anchor = useMemo(() => ({ current: trigger }), [trigger])
  const columns = Math.ceil(options.length / 2)
  const [position, setPosition] = useState<CSSProperties>()
  // 菜单挂在抽屉外，随滚动和移动端可视区域移动，不改变周期卡片高度。
  const place = useCallback((rect: DOMRect) => {
    const viewport = window.visualViewport
    const left = (viewport?.offsetLeft ?? 0) + 8
    const top = (viewport?.offsetTop ?? 0) + 8
    const width = (viewport?.width ?? window.innerWidth) - 16
    const height = (viewport?.height ?? window.innerHeight) - 16
    const menuWidth = Math.min(width, Math.max(240, columns * 78 + 14))
    const below = top + height - rect.bottom - 6
    const above = rect.top - top - 6
    const down = below >= (menu.current?.scrollHeight ?? 0) + 2 || below >= above
    setPosition({
      width: menuWidth,
      left: window.scrollX + Math.max(left, Math.min(rect.left, left + width - menuWidth)),
      top: window.scrollY + (down ? rect.bottom + 6 : rect.top - 6),
      maxHeight: Math.max(0, Math.min(height, down ? below : above)),
      transform: down ? undefined : 'translateY(-100%)',
    })
  }, [columns])
  useAnchorPosition(true, anchor, place)

  useLayoutEffect(() => {
    const el = menu.current!
    const selected = el.querySelector<HTMLButtonElement>('[aria-checked="true"]') ?? el.querySelector('button')
    selected?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const outside = (event: PointerEvent) => {
      const target = event.target as Element
      if (trigger.contains(target) || menu.current?.contains(target) || target.closest?.('[data-toast-viewport]')) return
      // 点遮罩时只收起菜单，避免同一次按下继续关闭抽屉。
      if (target instanceof Element && target.classList.contains('modal-overlay')) event.preventDefault()
      onClose()
    }
    document.addEventListener('pointerdown', outside, true)
    return () => document.removeEventListener('pointerdown', outside, true)
  }, [trigger, onClose])

  const handleKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Escape' || event.key === 'Tab') {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
      }
      trigger.focus({ preventScroll: true })
      onClose()
      return
    }
    const buttons = [...event.currentTarget.querySelectorAll('button')]
    const i = buttons.indexOf(event.target as HTMLButtonElement)
    const count = options.length
    const last = buttons.length - 1
    let next: number
    switch (event.key) {
      case 'ArrowRight': next = i === last ? 0 : i + 1; break
      case 'ArrowLeft': next = i === 0 ? last : i - 1; break
      case 'Home': next = 0; break
      case 'End': next = last; break
      case 'ArrowDown':
        next = i === count ? 0 : i + columns < count ? i + columns : value.overridden ? count : i % columns
        break
      case 'ArrowUp':
        next = i === count ? count - 1 : i >= columns ? i - columns : value.overridden ? count : i + columns < count ? i + columns : i
        break
      default: return
    }
    event.preventDefault()
    buttons[next]?.focus()
  }

  return createPortal(
    <div ref={menu} id={id} role="menu" aria-label={t('usage_stats.credentials_quota_history_plan_menu')}
      className={styles.menu} style={position} onKeyDown={handleKey}>
      <div role="group" className={styles.options} style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
        {options.map(plan => (
          <button type="button" role="menuitemradio" key={plan} tabIndex={-1} aria-checked={value.plan === plan}
            className={styles.option} onClick={() => onChoose(plan)}>
            <PlanBadge provider={provider} plan={plan} />
            {value.plan === plan && <span className={styles.check}><IconCheck size={10} aria-hidden="true" /></span>}
          </button>
        ))}
      </div>
      {value.overridden && (
        <div className={styles.footer}>
          <button type="button" role="menuitem" tabIndex={-1} className={styles.restore} onClick={() => onChoose(null)}>
            <IconRefreshCw size={13} aria-hidden="true" />
            {t('usage_stats.credentials_quota_history_plan_restore')}
            <PlanBadge provider={provider} plan={value.automatic} mixed={value.mixed} />
          </button>
        </div>
      )}
    </div>,
    document.body,
  )
}
