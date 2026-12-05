import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import styles from './PortalTooltip.module.scss'

const TOOLTIP_MAX_WIDTH = 280
const TOOLTIP_ESTIMATED_HEIGHT = 72
const TOOLTIP_OFFSET = 10
const TOOLTIP_VIEWPORT_PADDING = 8

type TooltipPlacementInput = {
  anchorTop: number
  anchorBottom: number
  viewportHeight: number
  tooltipHeight: number
}

type TooltipPlacement = {
  placement: 'above' | 'below'
  y: number
}

const resolveTooltipPlacement = ({
  anchorTop,
  anchorBottom,
  viewportHeight,
  tooltipHeight,
}: TooltipPlacementInput): TooltipPlacement => {
  const spaceBelow = viewportHeight - anchorBottom - TOOLTIP_OFFSET - TOOLTIP_VIEWPORT_PADDING
  const spaceAbove = anchorTop - TOOLTIP_OFFSET - TOOLTIP_VIEWPORT_PADDING
  const placement = spaceBelow >= tooltipHeight || spaceBelow >= spaceAbove ? 'below' : 'above'
  return {
    placement,
    y: placement === 'above' ? anchorTop - TOOLTIP_OFFSET : anchorBottom + TOOLTIP_OFFSET,
  }
}

export type PortalTooltipContent = string[] | ReactNode

export type PortalTooltipState = {
  lines: string[]
  content?: ReactNode
  x: number
  y: number
  placement: 'above' | 'below'
  anchorTop?: number
  anchorBottom?: number
}

type PortalTooltipTarget = {
  lines: string[]
  content?: ReactNode
  anchor: HTMLElement
}

const normalizeTooltipContent = (input: PortalTooltipContent): { lines: string[]; content?: ReactNode } => {
  if (Array.isArray(input) && input.every((item) => typeof item === 'string')) {
    return { lines: input }
  }
  return { lines: [], content: input }
}

export function usePortalTooltip({
  trackAnchor = false,
  maxWidth = TOOLTIP_MAX_WIDTH,
}: { trackAnchor?: boolean; maxWidth?: number } = {}) {
  const [tooltip, setTooltip] = useState<PortalTooltipState | null>(null)
  const hoverTargetRef = useRef<PortalTooltipTarget | null>(null)
  const focusTargetRef = useRef<PortalTooltipTarget | null>(null)

  const positionTooltip = useCallback((target: PortalTooltipTarget | null) => {
    if (!target?.anchor.isConnected) {
      setTooltip(null)
      return
    }

    // 浮层挂到 body 后不受滚动容器裁剪，并围绕当前 hover/focus 锚点限制在视口内。
    const viewportWidth = typeof window === 'undefined' ? 1024 : window.innerWidth
    const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
    const rect = target.anchor.getBoundingClientRect()
    const tooltipWidth = Math.min(
      maxWidth,
      Math.max(viewportWidth - TOOLTIP_VIEWPORT_PADDING * 2, 0),
    )
    const halfTooltipWidth = tooltipWidth / 2
    const minX = TOOLTIP_VIEWPORT_PADDING + halfTooltipWidth
    const maxX = viewportWidth - TOOLTIP_VIEWPORT_PADDING - halfTooltipWidth
    const anchorX = rect.left + rect.width / 2
    const x = maxX >= minX ? Math.max(minX, Math.min(anchorX, maxX)) : viewportWidth / 2
    const { placement, y } = resolveTooltipPlacement({
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
      viewportHeight,
      tooltipHeight: TOOLTIP_ESTIMATED_HEIGHT,
    })

    setTooltip({
      lines: target.lines,
      content: target.content,
      x,
      y,
      placement,
      anchorTop: rect.top,
      anchorBottom: rect.bottom,
    })
  }, [maxWidth])

  const syncTooltip = useCallback(() => {
    if (hoverTargetRef.current && !hoverTargetRef.current.anchor.isConnected) {
      hoverTargetRef.current = null
    }
    if (focusTargetRef.current && !focusTargetRef.current.anchor.isConnected) {
      focusTargetRef.current = null
    }
    positionTooltip(hoverTargetRef.current ?? focusTargetRef.current)
  }, [positionTooltip])

  const showOnMouseEnter = useCallback((content: PortalTooltipContent, anchor: HTMLElement) => {
    hoverTargetRef.current = { ...normalizeTooltipContent(content), anchor }
    syncTooltip()
  }, [syncTooltip])

  const hideOnMouseLeave = useCallback((anchor: HTMLElement) => {
    if (hoverTargetRef.current?.anchor === anchor) {
      hoverTargetRef.current = null
    }
    syncTooltip()
  }, [syncTooltip])

  const showOnFocus = useCallback((content: PortalTooltipContent, anchor: HTMLElement) => {
    focusTargetRef.current = { ...normalizeTooltipContent(content), anchor }
    syncTooltip()
  }, [syncTooltip])

  const hideOnBlur = useCallback((anchor: HTMLElement) => {
    if (focusTargetRef.current?.anchor === anchor) {
      focusTargetRef.current = null
    }
    syncTooltip()
  }, [syncTooltip])

  const dismiss = useCallback((): boolean => {
    const dismissed = hoverTargetRef.current !== null || focusTargetRef.current !== null
    hoverTargetRef.current = null
    focusTargetRef.current = null
    setTooltip(null)
    return dismissed
  }, [])

  const isOpen = tooltip !== null
  useEffect(() => {
    if (!trackAnchor || !isOpen) return

    // 卡片轮询换位不会触发 resize/scroll；仅在提示打开时跟踪位置，避免空闲轮询。
    let frame: number
    let previousRect: DOMRect | null = null
    const trackPosition = () => {
      const target = hoverTargetRef.current ?? focusTargetRef.current
      if (!target?.anchor.isConnected) {
        dismiss()
        return
      }
      const rect = target.anchor.getBoundingClientRect()
      if (!previousRect || rect.left !== previousRect.left || rect.top !== previousRect.top
        || rect.width !== previousRect.width || rect.height !== previousRect.height) {
        previousRect = rect
        syncTooltip()
      }
      frame = window.requestAnimationFrame(trackPosition)
    }
    frame = window.requestAnimationFrame(trackPosition)
    return () => window.cancelAnimationFrame(frame)
  }, [trackAnchor, isOpen, dismiss, syncTooltip])

  useEffect(() => {
    const repositionTooltip = () => {
      if (hoverTargetRef.current || focusTargetRef.current) {
        syncTooltip()
      }
    }
    window.addEventListener('resize', repositionTooltip)
    window.addEventListener('scroll', repositionTooltip, true)
    return () => {
      window.removeEventListener('resize', repositionTooltip)
      window.removeEventListener('scroll', repositionTooltip, true)
    }
  }, [syncTooltip])

  return {
    tooltip,
    showOnMouseEnter,
    hideOnMouseLeave,
    showOnFocus,
    hideOnBlur,
    dismiss,
  }
}

export type TooltipDismissOptions = {
  /** 提示已打开且当前允许交互；为 false 时不注册任何监听。 */
  open: boolean
  /** 关闭提示；仅在确实关掉了打开的提示时返回 true。 */
  dismiss: () => boolean
  /** 提供时，在锚点外按下指针也关闭提示；capture 决定是否在捕获阶段处理。 */
  outsidePointer?: { anchorRef: RefObject<HTMLElement | null>; capture: boolean }
}

/**
 * 抽屉等父层会在冒泡阶段响应 Escape；提示打开时先在 document 捕获阶段关闭提示。
 * 只有 dismiss() 确实关掉提示才阻止默认行为和传播，没有可关闭的提示时 Escape 照常交给父层。
 */
export function useTooltipDismiss({ open, dismiss, outsidePointer }: TooltipDismissOptions) {
  const anchorRef = outsidePointer?.anchorRef
  const pointerCapture = outsidePointer?.capture

  useEffect(() => {
    if (!open) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && dismiss()) {
        event.preventDefault()
        event.stopPropagation()
      }
    }
    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (!anchorRef?.current?.contains(event.target as Node)) dismiss()
    }
    document.addEventListener('keydown', closeOnEscape, true)
    if (anchorRef) document.addEventListener('pointerdown', closeOnOutsidePointer, pointerCapture)
    return () => {
      document.removeEventListener('keydown', closeOnEscape, true)
      if (anchorRef) document.removeEventListener('pointerdown', closeOnOutsidePointer, pointerCapture)
    }
  }, [open, dismiss, anchorRef, pointerCapture])
}

export interface PortalTooltipProps {
  tooltip: PortalTooltipState | null
  id?: string
  className?: string
  children?: ReactNode
}

export function PortalTooltip({ tooltip, id, className, children }: PortalTooltipProps) {
  const tooltipRef = useRef<HTMLDivElement | null>(null)
  const [measuredPosition, setMeasuredPosition] = useState<{
    tooltip: PortalTooltipState
    x: number
    placement: 'above' | 'below'
    y: number
  } | null>(null)

  useLayoutEffect(() => {
    if (!tooltip || tooltip.anchorTop === undefined || tooltip.anchorBottom === undefined) {
      return
    }

    const renderedTooltip = tooltipRef.current
    if (!renderedTooltip) return
    const { anchorTop, anchorBottom } = tooltip
    const measure = () => {
      const measuredHeight = renderedTooltip.getBoundingClientRect().height
      if (!Number.isFinite(measuredHeight) || measuredHeight <= 0) return

      const viewportHeight = typeof window === 'undefined' ? 768 : window.innerHeight
      const nextPosition = resolveTooltipPlacement({ anchorTop, anchorBottom, viewportHeight, tooltipHeight: measuredHeight })
      setMeasuredPosition((current) => (
        current?.tooltip === tooltip
        && current.x === tooltip.x
        && current.placement === nextPosition.placement
        && current.y === nextPosition.y
          ? current
          : { tooltip, x: tooltip.x, ...nextPosition }
      ))
    }
    measure()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure)
    observer?.observe(renderedTooltip)
    return () => observer?.disconnect()
  }, [tooltip, children])

  if (!tooltip || typeof document === 'undefined') return null

  const position = measuredPosition?.tooltip === tooltip ? measuredPosition : tooltip
  const classes = [styles.tooltip, className ?? ''].filter(Boolean).join(' ')
  const renderedContent = children !== undefined
    ? children
    : tooltip.content !== undefined
      ? tooltip.content
      : tooltip.lines.map((line, index) => <span key={`${index}-${line}`}>{line}</span>)

  return createPortal(
    <div
      id={id}
      ref={tooltipRef}
      className={classes}
      role="tooltip"
      style={{
        left: position.x,
        top: position.y,
        transform: position.placement === 'above'
          ? 'translate(-50%, -100%)'
          : 'translateX(-50%)',
      }}
    >
      {renderedContent}
    </div>,
    document.body,
  )
}
