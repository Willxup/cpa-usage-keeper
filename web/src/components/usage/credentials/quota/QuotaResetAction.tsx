import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Button } from '@/components/ui/Button'
import { LoadingSpinner } from '@/components/ui/LoadingSpinner'
import { IconGaugeReset } from '@/components/ui/icons'
import { fetchClaudeResetGrants, fetchUsageQuotaResetCredits } from '@/lib/api'
import type { ClaudeResetGrantsResponse, UsageQuotaResetCredit, UsageQuotaResetCreditsResponse, UsageQuotaResetResponse, UsageQuotaResetSelection } from '@/lib/types'
import { getIntlTimeZone } from '@/utils/usage/timeLabels'
import styles from './CredentialQuota.module.scss'
import shared from '../CredentialSections.module.scss'

type QuotaResetPopoverPosition = { top?: number; bottom?: number; right: number; maxHeight: number }
const RESET_CREDITS_LOOKUP_TIMEOUT_MS = 5_000
const RESET_CREDITS_POPOVER_VIEWPORT_MARGIN = 12
const RESET_CREDITS_POPOVER_OFFSET = 8
const RESET_CREDITS_POPOVER_MAX_HEIGHT = 360
const RESET_CREDITS_POPOVER_MAX_WIDTH = 336
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ')

const isSameRadioGroup = (first: HTMLElement | null, second: HTMLElement): boolean => (
  first instanceof HTMLInputElement
  && second instanceof HTMLInputElement
  && first.type === 'radio'
  && second.type === 'radio'
  && Boolean(first.name)
  && first.name === second.name
)

// 同名 radio 组在键盘 Tab 顺序中仅占据一个焦点停靠点（已选中的项，若均未选中则取首项）。
const getTabbableElements = (container: HTMLElement): HTMLElement[] => {
  const candidates = Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) => !element.closest('[inert]') && element.getAttribute('aria-hidden') !== 'true',
  )
  const checkedRadioByName = new Map<string, HTMLInputElement>()
  for (const element of candidates) {
    if (element instanceof HTMLInputElement && element.type === 'radio' && element.name && element.checked) {
      checkedRadioByName.set(element.name, element)
    }
  }
  const seenRadioGroups = new Set<string>()
  return candidates.filter((element) => {
    if (!(element instanceof HTMLInputElement) || element.type !== 'radio' || !element.name) {
      return true
    }
    const checked = checkedRadioByName.get(element.name)
    if (checked) {
      return element === checked
    }
    if (seenRadioGroups.has(element.name)) {
      return false
    }
    seenRadioGroups.add(element.name)
    return true
  })
}

export function QuotaResetAction({
  authIndex,
  timeZone,
  resetCredits,
  disabled,
  loading,
  fetchResetCredits = fetchUsageQuotaResetCredits,
  provider = 'codex',
  variant = 'card',
  fetchClaudeGrants = fetchClaudeResetGrants,
  onConfirm,
}: {
  authIndex: string
  timeZone?: string
  resetCredits: number
  disabled: boolean
  loading: boolean
  fetchResetCredits?: (authIndex: string, signal?: AbortSignal) => Promise<UsageQuotaResetCreditsResponse>
  provider?: 'claude' | 'codex'
  variant?: 'card' | 'list'
  fetchClaudeGrants?: typeof fetchClaudeResetGrants
  onConfirm: (selection?: UsageQuotaResetSelection) => Promise<UsageQuotaResetResponse | void>
}) {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const [popoverPosition, setPopoverPosition] = useState<QuotaResetPopoverPosition | null>(null)
  const [resetCreditsDetails, setResetCreditsDetails] = useState<UsageQuotaResetCreditsResponse | null>(null)
  const [resetCreditsLoading, setResetCreditsLoading] = useState(false)
  const [resetCreditsFailed, setResetCreditsFailed] = useState(false)
  const [selectedCodexCreditId, setSelectedCodexCreditId] = useState('')
  const [codexCreditReload, setCodexCreditReload] = useState(0)
  const [claudeDetails, setClaudeDetails] = useState<ClaudeResetGrantsResponse | null>(null)
  const [selectedClaudeGrantId, setSelectedClaudeGrantId] = useState('')
  const [claudeMessage, setClaudeMessage] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const currentActionRef = useRef(`${provider}:${authIndex}`)
  currentActionRef.current = `${provider}:${authIndex}`
  const mountedRef = useRef(true)
  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false } }, [])
  const tooltipId = useId()
  const popoverId = useId()
  const actionRef = useRef<HTMLDivElement | null>(null)
  const popoverRef = useRef<HTMLDivElement | null>(null)
  const buttonRef = useRef<HTMLButtonElement | null>(null)
  const restoreFocusRef = useRef(false)
  const focusedOpenRef = useRef(false)
  const triggerPointerDownRef = useRef(false)
  const openFocusModeRef = useRef<'keyboard' | 'pointer'>('keyboard')

  const closePopover = useCallback((restoreFocus: boolean) => {
    restoreFocusRef.current = restoreFocus
    setOpen(false)
  }, [])

  useEffect(() => {
    if (!open && restoreFocusRef.current) {
      restoreFocusRef.current = false
      buttonRef.current?.focus()
    }
  }, [open])

  useLayoutEffect(() => {
    if (!open) {
      focusedOpenRef.current = false
      return
    }
    if (!focusedOpenRef.current && popoverRef.current) {
      // 指针点击打开时聚焦无描边的 dialog 容器避免按钮出现多余 focus-visible 焦点圈；键盘打开则直接进入首个可用控件。
      const focusTarget = openFocusModeRef.current === 'pointer'
        ? popoverRef.current
        : (getTabbableElements(popoverRef.current)[0] ?? popoverRef.current)
      focusTarget.focus({ preventScroll: true })
      focusedOpenRef.current = true
    }
  }, [open])

  const updatePopoverPosition = useCallback(() => {
    if (typeof window === 'undefined') {
      return
    }
    const button = buttonRef.current
    if (!button) {
      return
    }
    const rect = button.getBoundingClientRect()
    const viewportWidth = window.innerWidth
    const viewportHeight = window.innerHeight
    const spaceBelow = Math.max(0, viewportHeight - rect.bottom - RESET_CREDITS_POPOVER_VIEWPORT_MARGIN - RESET_CREDITS_POPOVER_OFFSET)
    const spaceAbove = Math.max(0, rect.top - RESET_CREDITS_POPOVER_VIEWPORT_MARGIN - RESET_CREDITS_POPOVER_OFFSET)
    const maxHeight = provider === 'claude' ? 400 : RESET_CREDITS_POPOVER_MAX_HEIGHT
    const openBelow = spaceBelow >= maxHeight || spaceBelow >= spaceAbove
    const availableHeight = openBelow ? spaceBelow : spaceAbove
    const popupWidth = Math.max(0, Math.min(RESET_CREDITS_POPOVER_MAX_WIDTH, viewportWidth - RESET_CREDITS_POPOVER_VIEWPORT_MARGIN * 2))
    const maxRight = Math.max(RESET_CREDITS_POPOVER_VIEWPORT_MARGIN, viewportWidth - popupWidth - RESET_CREDITS_POPOVER_VIEWPORT_MARGIN)
    const sharedPosition = {
      right: Math.min(maxRight, Math.max(RESET_CREDITS_POPOVER_VIEWPORT_MARGIN, Math.round(viewportWidth - rect.right))),
      maxHeight: Math.max(0, Math.min(maxHeight, availableHeight)),
    }
    // popover 使用 fixed 并限制在视口安全边距内，同时选择空间更充足的一侧避免被卡片或视口边缘裁切。
    setPopoverPosition(openBelow
      ? { ...sharedPosition, top: Math.round(rect.bottom + RESET_CREDITS_POPOVER_OFFSET) }
      : { ...sharedPosition, bottom: Math.round(viewportHeight - rect.top + RESET_CREDITS_POPOVER_OFFSET) })
  }, [provider])

  useEffect(() => {
    if (!open) {
      return
    }
    const refreshPopoverPosition = () => updatePopoverPosition()
    window.addEventListener('resize', refreshPopoverPosition)
    window.addEventListener('scroll', refreshPopoverPosition, true)
    return () => {
      window.removeEventListener('resize', refreshPopoverPosition)
      window.removeEventListener('scroll', refreshPopoverPosition, true)
    }
  }, [open, updatePopoverPosition])

  useEffect(() => {
    if (!open) {
      return
    }
    const controller = new AbortController()
    let active = true
    const timeoutID = window.setTimeout(() => {
      if (!active) {
        return
      }
      active = false
      controller.abort()
      setResetCreditsFailed(true)
      setResetCreditsLoading(false)
    }, provider === 'claude' ? 20_000 : RESET_CREDITS_LOOKUP_TIMEOUT_MS)
    // Claude 确认需要本次查询的 grant 与组织 UUID；Codex 保留明细失败后的缓存回退。
    const lookup = provider === 'claude' ? fetchClaudeGrants(authIndex, controller.signal) : fetchResetCredits(authIndex, controller.signal)
    void lookup
      .then((response) => {
        if (active) {
          if (provider === 'claude') {
            const details = response as ClaudeResetGrantsResponse
            setClaudeDetails(details)
            setSelectedClaudeGrantId(details.selectedGrantId ?? '')
          } else {
            const details = response as UsageQuotaResetCreditsResponse
            const credits = [...details.credits].sort((left, right) => resetCreditExpiryTime(left.expiresAt) - resetCreditExpiryTime(right.expiresAt))
            setResetCreditsDetails({ ...details, credits })
            // 首次打开预选最早到期的卡，所选卡失效后由用户重新选择。
            setSelectedCodexCreditId(codexCreditReload === 0 ? credits.find((credit) => credit.id)?.id ?? '' : '')
          }
        }
      })
      .catch(() => {
        if (active) {
          setResetCreditsFailed(true)
        }
      })
      .finally(() => {
        if (!active) {
          return
        }
        active = false
        window.clearTimeout(timeoutID)
        setResetCreditsLoading(false)
      })
    return () => {
      active = false
      window.clearTimeout(timeoutID)
      controller.abort()
    }
  }, [authIndex, codexCreditReload, fetchResetCredits, fetchClaudeGrants, open, provider])

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return
    }
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target
      if (!(target instanceof Node)) {
        return
      }
      if (actionRef.current?.contains(target) || popoverRef.current?.contains(target)) {
        return
      }
      // 点击外部控件时让焦点自然落在目标位置，不抢回触发按钮。
      closePopover(false)
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        closePopover(true)
        return
      }
      if (event.key !== 'Tab' || !popoverRef.current) {
        return
      }
      const popover = popoverRef.current
      const tabbables = getTabbableElements(popover)
      if (tabbables.length === 0) {
        event.preventDefault()
        popover.focus({ preventScroll: true })
        return
      }
      const first = tabbables[0]
      const last = tabbables[tabbables.length - 1]
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : null
      const activeInside = Boolean(active && popover.contains(active))
      // 弹层位于 document.body 末尾，拦截边界 Tab/Shift+Tab 以将键盘焦点循环限制在对话框内部。
      if (event.shiftKey) {
        if (!activeInside || active === popover || active === first || isSameRadioGroup(active, first)) {
          event.preventDefault()
          last.focus()
        }
        return
      }
      if (!activeInside || active === popover || active === last || isSameRadioGroup(active, last)) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    document.addEventListener('keydown', handleKeyDown)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown)
      document.removeEventListener('keydown', handleKeyDown)
    }
  }, [closePopover, open])

  const shouldRestoreFocusAfterConfirm = () => {
    if (typeof document === 'undefined') return false
    const active = document.activeElement
    return !active || active === document.body || Boolean(popoverRef.current?.contains(active))
  }

  const handleConfirm = async () => {
    if (submittingRef.current || confirmDisabled) return
    const organizationId = claudeDetails?.organizationId
    const selection = provider === 'claude' && organizationId
      ? { grantId: selectedClaudeGrantId, organizationId }
      : selectedCodexCreditId ? { creditId: selectedCodexCreditId } : undefined
    const actionKey = `${provider}:${authIndex}`
    const isCurrent = () => mountedRef.current && currentActionRef.current === actionKey
    submittingRef.current = true
    setSubmitting(true)
    try {
      const result = await onConfirm(selection)
      if (!isCurrent()) return
      if (provider === 'codex' && result?.code === 'no_credit') {
        setSelectedCodexCreditId('')
        setResetCreditsDetails(null)
        setResetCreditsFailed(false)
        setResetCreditsLoading(true)
        setCodexCreditReload((reload) => reload + 1)
      } else if (provider === 'claude' && result?.code !== 'reset' && result?.code !== 'already_used') {
        setClaudeMessage(result?.code ?? 'unknown')
        setClaudeDetails(null)
      } else {
        closePopover(shouldRestoreFocusAfterConfirm())
      }
    } catch {
      if (!isCurrent()) return
      if (provider === 'claude') {
        setClaudeMessage('unknown')
        setClaudeDetails(null)
      } else {
        closePopover(shouldRestoreFocusAfterConfirm())
      }
    } finally {
      if (isCurrent()) { submittingRef.current = false; setSubmitting(false) }
    }
  }

  const handleToggleOpen = (event: MouseEvent<HTMLButtonElement>) => {
    const openedByPointer = triggerPointerDownRef.current || event.detail > 0
    triggerPointerDownRef.current = false
    if (open) {
      closePopover(false)
      return
    }
    openFocusModeRef.current = openedByPointer ? 'pointer' : 'keyboard'
    updatePopoverPosition()
    setResetCreditsDetails(null)
    setResetCreditsFailed(false)
    setResetCreditsLoading(true)
    setSelectedCodexCreditId('')
    setCodexCreditReload(0)
    setClaudeDetails(null)
    setClaudeMessage('')
    setSelectedClaudeGrantId('')
    setOpen(true)
  }

  const resetCreditsCountFromDetails = resetCreditsDetails && resetCreditsDetails.credits.length > 0
    ? resetCreditsDetails.credits.length
    : null
  // 与 CPAMC 保持一致：实时次数未知时先使用有效明细数量，仍未知则回退打开前的缓存次数。
  const displayResetCredits = provider === 'claude' ? claudeDetails?.status?.availableCount ?? resetCredits : resetCreditsDetails?.availableCount ?? resetCreditsCountFromDetails ?? resetCredits
  const resetCreditsExplicitlyUnavailable = resetCreditsDetails !== null
    && resetCreditsDetails.availableCount !== null
    && resetCreditsDetails.availableCount <= 0
  const resetCreditsDetailsIncomplete = resetCreditsDetails !== null && (
    (resetCreditsDetails.availableCount === null && resetCreditsDetails.credits.length === 0)
    || (resetCreditsDetails.availableCount !== null && resetCreditsDetails.availableCount > resetCreditsDetails.credits.length)
    || resetCreditsDetails.credits.some((credit) => !credit.id)
  )
  const confirmDisabled = loading || submitting || resetCreditsLoading || (provider === 'claude'
    ? resetCreditsFailed || !claudeDetails?.status?.grants.some((grant) => grant.id === selectedClaudeGrantId) || !claudeDetails.organizationId
    : resetCreditsExplicitlyUnavailable || (codexCreditReload > 0 && !selectedCodexCreditId))
  const busy = loading || submitting
  const resetTitle = t(provider === 'claude' ? 'usage_stats.claude_reset_title' : 'usage_stats.credentials_quota_reset_title')

  const popover = open ? (
    <div
      id={popoverId}
      ref={popoverRef}
      tabIndex={-1}
      className={`${styles.credentialQuotaResetPopover} ${provider === 'claude' ? styles.credentialQuotaResetClaudePopover : ''}`.trim()}
      role="dialog"
      aria-label={resetTitle}
      style={popoverPosition ?? undefined}
    >
      <p className={styles.credentialQuotaResetTitle}>{resetTitle}</p>
      <p className={styles.credentialQuotaResetMessage}>
        <span className={styles.credentialQuotaResetCountLine}>
          <span className={styles.credentialQuotaResetCount}>{displayResetCredits}</span>
          <span>{t('usage_stats.credentials_quota_reset_message_suffix')}</span>
        </span>
        <span>{t('usage_stats.credentials_quota_reset_message_prompt')}</span>
      </p>
      <div className={styles.credentialQuotaResetExpiry} aria-live="polite">
        <p className={styles.credentialQuotaResetExpiryTitle}>{t(provider === 'claude' ? 'usage_stats.claude_reset_grants_title' : 'usage_stats.credentials_quota_reset_expiry_title')}</p>
        {resetCreditsLoading && (
          <div className={styles.credentialQuotaResetExpiryStatus}>
            <LoadingSpinner size={12} />
            <span>{t(provider === 'claude' ? 'usage_stats.claude_reset_loading' : 'usage_stats.credentials_quota_reset_expiry_loading')}</span>
          </div>
        )}
        {!resetCreditsLoading && provider === 'codex' && resetCreditsDetails && resetCreditsDetails.credits.length > 0 && (
          <CodexResetCreditOptions
            credits={resetCreditsDetails.credits}
            timeZone={timeZone}
            selectedId={selectedCodexCreditId}
            disabled={busy}
            groupName={`${tooltipId}-credits`}
            onSelect={(creditId) => { if (!submittingRef.current && !loading) setSelectedCodexCreditId(creditId) }}
          />
        )}
        {!resetCreditsLoading && provider === 'claude' && (
          <ClaudeResetDetails details={claudeDetails ? { ...claudeDetails, selectedGrantId: selectedClaudeGrantId } : null} timeZone={timeZone} failed={resetCreditsFailed} message={claudeMessage} disabled={busy || !!claudeMessage} groupName={`${tooltipId}-grants`} onSelect={(grantId) => { if (!submittingRef.current && !loading) setSelectedClaudeGrantId(grantId) }} />
        )}
        {!resetCreditsLoading && provider !== 'claude' && resetCreditsExplicitlyUnavailable && (
          <p className={styles.credentialQuotaResetExpiryStatus}>{t('usage_stats.credentials_quota_reset_expiry_empty')}</p>
        )}
        {!resetCreditsLoading && provider !== 'claude' && (resetCreditsFailed || resetCreditsDetailsIncomplete) && (
          <p className={`${styles.credentialQuotaResetExpiryStatus} ${styles.credentialQuotaResetExpiryWarning}`.trim()}>
            {codexCreditReload === 0 && !selectedCodexCreditId && !resetCreditsExplicitlyUnavailable
              ? t('usage_stats.credentials_quota_reset_expiry_fallback')
              : t('usage_stats.credentials_quota_reset_expiry_failed')}
          </p>
        )}
        {provider === 'codex' && codexCreditReload > 0 && !selectedCodexCreditId && (
          <p className={`${styles.credentialQuotaResetExpiryStatus} ${styles.credentialQuotaResetExpiryWarning}`.trim()}>
            {t('usage_stats.credentials_quota_reset_credit_unavailable')}
          </p>
        )}
      </div>
      <div className={styles.credentialQuotaResetActions}>
        <Button type="button" variant="secondary" size="sm" appearance="action" onClick={() => closePopover(true)} disabled={busy}>
          {t('common.cancel')}
        </Button>
        <Button type="button" variant="primary" size="sm" appearance="action" loading={busy} disabled={confirmDisabled} aria-busy={busy} onClick={() => void handleConfirm()}>
          {t('usage_stats.credentials_quota_reset_confirm')}
        </Button>
      </div>
    </div>
  ) : null

  return (
    <div ref={actionRef} className={styles.credentialQuotaResetAction}>
      <button
        ref={buttonRef}
        type="button"
        className={`${shared.credentialRowResetButton} ${variant === 'card' ? shared.credentialCardActionButton : ''} ${loading ? shared.credentialRowRefreshButtonLoading : ''}`.trim()}
        onPointerDown={() => { triggerPointerDownRef.current = true }}
        onKeyDown={() => { triggerPointerDownRef.current = false }}
        onClick={handleToggleOpen}
        disabled={disabled}
        aria-label={t('usage_stats.credentials_quota_reset_button', { count: String(resetCredits) })}
        aria-describedby={open ? undefined : tooltipId}
        aria-busy={loading}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        aria-haspopup="dialog"
      >
        {loading ? <LoadingSpinner size={variant === 'card' ? 15 : 13} /> : <IconGaugeReset size={variant === 'card' ? 15 : 13} />}
      </button>
      {!open && (
        <span id={tooltipId} className={styles.credentialQuotaResetTooltip} role="tooltip">
          <span className={styles.credentialQuotaResetCount}>{resetCredits}</span>
          <span>{t('usage_stats.credentials_quota_reset_tooltip_suffix')}</span>
        </span>
      )}
      {popover ? (typeof document !== 'undefined' ? createPortal(popover, document.body) : popover) : null}
    </div>
  )
}

function CodexResetCreditOptions({ credits, timeZone, selectedId, disabled, groupName, onSelect }: {
  credits: UsageQuotaResetCredit[]
  timeZone?: string
  selectedId: string
  disabled: boolean
  groupName: string
  onSelect: (creditId: string) => void
}) {
  const { t } = useTranslation()
  const groupLabel = credits.some((credit) => credit.id) ? t('usage_stats.credentials_quota_reset_expiry_title') : undefined
  return (
    <div
      role={groupLabel ? 'radiogroup' : undefined}
      aria-label={groupLabel}
      className={styles.credentialQuotaResetExpiryList}
    >
      {credits.map((credit, index) => {
        const label = t('usage_stats.credentials_quota_reset_expiry_item', { index: index + 1 })
        const expiry = formatResetCreditExpiry(credit.expiresAt, timeZone)
        if (!credit.id) {
          return (
            <div key={`${credit.expiresAt}-${index}`} className={styles.credentialQuotaResetExpiryRow}>
              <span>{label}</span>
              <strong>{expiry}</strong>
            </div>
          )
        }
        const selected = credit.id === selectedId
        return (
          <label key={credit.id} className={`${styles.credentialQuotaResetExpiryRow} ${styles.credentialQuotaResetGrant} ${selected ? styles.credentialQuotaResetGrantSelected : ''}`.trim()}>
            <span className={styles.credentialQuotaResetGrantLine}>
              <span className={styles.credentialQuotaResetGrantChoice}>
                <input type="radio" name={groupName} value={credit.id} checked={selected} disabled={disabled} onChange={() => onSelect(credit.id)} />
                {label}
              </span>
              <strong>{expiry}</strong>
            </span>
          </label>
        )
      })}
    </div>
  )
}

function ClaudeResetDetails({ details, timeZone, failed, message, disabled, groupName, onSelect }: { details: ClaudeResetGrantsResponse | null; timeZone?: string; failed: boolean; message: string; disabled: boolean; groupName: string; onSelect: (grantId: string) => void }) {
  const { t } = useTranslation()
  const status = details?.status
  const grant = status?.grants.find((item) => item.id === details?.selectedGrantId)
  // 上游范围直接展示原值，保留顺序与重复值。
  const scope = (clears: string[]) => clears.length ? clears.join(' / ') : t('usage_stats.claude_reset_scope_unknown')
  const messages = new Set(['unknown', 'not_limited', 'cooldown', 'ineligible', 'unavailable', 'rate_limited', 'auth_error', 'status_unavailable'])
  let code = message
  if (!code && (failed || !details?.status || !details.organizationId)) code = 'status_unavailable'
  if (!code && !details?.selectedGrantId) code = 'unavailable'
  const empty = !message && !failed && !!status && !!details?.organizationId && status.grants.length === 0
  return (
    <>
      {status && status.grants.length > 0 && <div role="radiogroup" aria-label={t('usage_stats.claude_reset_grants_title')} className={styles.credentialQuotaResetExpiryList}>
      {status.grants.map((item, index) => {
        const selected = item.id === details?.selectedGrantId
        return (
          <label key={item.id} data-claude-grant={item.id} className={`${styles.credentialQuotaResetExpiryRow} ${styles.credentialQuotaResetGrant} ${selected ? styles.credentialQuotaResetGrantSelected : ''}`.trim()}>
            <div className={styles.credentialQuotaResetGrantLine}>
              <span className={styles.credentialQuotaResetGrantChoice}><input type="radio" name={groupName} value={item.id} checked={selected} disabled={disabled} onChange={() => onSelect(item.id)} aria-label={item.label || t('usage_stats.claude_reset_grant', { index: index + 1 })} />{item.label || t('usage_stats.claude_reset_grant', { index: index + 1 })}</span>
              <strong>{t('usage_stats.claude_reset_grant_count', { left: item.resetsLeft })}</strong>
            </div>
            <p className={styles.credentialQuotaResetExpiryStatus}>{scope(item.clears)}</p>
            <div className={styles.credentialQuotaResetGrantLine}>
              <span>{t('usage_stats.claude_reset_expires')}</span>
              <strong>{item.endsAt ? formatResetCreditExpiry(item.endsAt, timeZone) : t('usage_stats.claude_reset_no_expiry')}</strong>
            </div>
          </label>
        )
      })}
      </div>}
      {grant && <p className={styles.credentialQuotaResetExpiryStatus}>{scope(grant.clears)}</p>}
      {code && <p role="status" className={`${styles.credentialQuotaResetExpiryStatus} ${empty ? '' : styles.credentialQuotaResetExpiryWarning}`.trim()}>{t(`usage_stats.claude_reset_${messages.has(code) ? code : 'unavailable'}`)}</p>}
    </>
  )
}

function resetCreditExpiryTime(value: string): number {
  const expiresAt = Date.parse(value)
  return Number.isNaN(expiresAt) ? Number.MAX_SAFE_INTEGER : expiresAt
}

function formatResetCreditExpiry(value: string, timeZone: string | undefined): string {
  const resolvedTimeZone = getIntlTimeZone(timeZone)
  const date = new Date(value)
  if (!resolvedTimeZone || Number.isNaN(date.getTime())) {
    return value
  }
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: resolvedTimeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
      timeZoneName: 'longOffset',
    }).format(date).replace(',', '')
  } catch {
    return value
  }
}

