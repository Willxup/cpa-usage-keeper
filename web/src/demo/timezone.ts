// Demo 统一使用 UTC，不随访问者浏览器或测试进程的时区变化。
export const DEMO_TIMEZONE = 'UTC'

export function zonedParts(time: number) {
  const date = new Date(time)
  return {
    year: date.getUTCFullYear(),
    month: date.getUTCMonth() + 1,
    day: date.getUTCDate(),
    hour: date.getUTCHours(),
    minute: date.getUTCMinutes(),
    second: date.getUTCSeconds(),
  }
}

export function dayStart(time: number, offset = 0) {
  if (!Number.isFinite(time)) return NaN
  const date = new Date(time)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + offset)
}

export function parseDay(value: string) {
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  if (!match) return NaN
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const ms = Date.UTC(year, month - 1, day)
  const date = new Date(ms)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return NaN
  return ms
}

export function weekdayAndMinute(time: number) {
  const date = new Date(time)
  return { weekday: date.getUTCDay(), minute: date.getUTCHours() * 60 + date.getUTCMinutes() }
}
