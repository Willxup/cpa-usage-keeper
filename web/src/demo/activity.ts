import type { UsageActivityWindow } from '@/lib/types'
import { dayStart } from './timezone'

const count = 364
const second = 1000
const localDay = dayStart
const nextDay = (time: number, offset = 1) => dayStart(time, offset)

// 镜像正式 Activity 的 grain 和整数秒边界，按 Demo 响应时区计算自然日；窗口始终 7×52 格。
export function activityWindow(params: URLSearchParams): UsageActivityWindow {
  const requested = params.get('window')
  if (requested === 'week' || requested === 'month' || requested === 'year') return requested
  if (requested) return 'day'
  const range = params.get('range') || '8h'
  if (range === 'custom' && params.get('unit') === 'day') return 'year'
  const match = /^(\d+)d$/.exec(range)
  if (!match || +match[1] === 1) return 'day'
  return +match[1] <= 7 ? 'week' : +match[1] <= 30 ? 'month' : 'year'
}

export function activityBuckets(window: UsageActivityWindow, reference: number) {
  const buckets: Array<{ start: number; end: number }> = []
  if (window === 'year') {
    let end = localDay(reference)
    if (reference !== end) end = nextDay(end)
    for (let i = count; i > 0; i--) buckets.push({ start: nextDay(end, -i), end: nextDay(end, 1 - i) })
    return buckets
  }
  if (window === 'day') {
    // 从包含参考时刻的格子倒退；每个自然日单独按 364 等分整数秒。
    let cursor = reference
    for (let i = 0; i < count; i++) {
      const day = localDay(cursor), end = nextDay(day), duration = (end - day) / second
      const boundary = (index: number) => day + Math.floor(index * duration / count) * second
      let index = Math.min(count - 1, Math.floor((cursor - day) / (end - day) * count))
      while (index < count - 1 && cursor >= boundary(index + 1)) index++
      while (index > 0 && cursor < boundary(index)) index--
      const aligned = cursor === boundary(index) ? boundary(index) : boundary(index + 1)
      const before = aligned - 1, prevDay = localDay(before), prevEnd = nextDay(prevDay), prevDuration = (prevEnd - prevDay) / second
      let prevIndex = Math.min(count - 1, Math.floor((before - prevDay) / (prevEnd - prevDay) * count))
      const prevBoundary = (n: number) => prevDay + Math.floor(n * prevDuration / count) * second
      while (prevIndex < count - 1 && before >= prevBoundary(prevIndex + 1)) prevIndex++
      while (prevIndex > 0 && before < prevBoundary(prevIndex)) prevIndex--
      buckets.push({ start: prevBoundary(prevIndex), end: prevBoundary(prevIndex + 1) })
      cursor = prevBoundary(prevIndex)
    }
    return buckets.reverse()
  }
  const widthSeconds = (window === 'week' ? 7 : 30) * 86400
  const boundary = (index: number) => Math.floor(index * widthSeconds / count) * second
  let index = Math.floor(reference / second * count / widthSeconds)
  while (reference >= boundary(index + 1)) index++
  while (reference < boundary(index)) index--
  const endIndex = reference === boundary(index) ? index : index + 1
  for (let i = endIndex - count; i < endIndex; i++) buckets.push({ start: boundary(i), end: boundary(i + 1) })
  return buckets
}
