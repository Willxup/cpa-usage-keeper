// Demo 模拟用户数据库配置的时区，不随访问者浏览器或测试进程的时区变化。
export const DEMO_TIMEZONE = 'Asia/Shanghai'
const formatter = new Intl.DateTimeFormat('en-US', {
  timeZone: DEMO_TIMEZONE, calendar: 'gregory', numberingSystem: 'latn', hourCycle: 'h23',
  year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
})

function utcCalendar(year: number, month: number, day: number, hour = 0, minute = 0, second = 0) {
  const date = new Date(0)
  date.setUTCFullYear(year, month - 1, day)
  date.setUTCHours(hour, minute, second, 0)
  return date.getTime()
}

export function zonedParts(time: number) {
  const parts = Object.fromEntries(formatter.formatToParts(time).map(part => [part.type, Number(part.value)]))
  return { year: parts.year, month: parts.month, day: parts.day, hour: parts.hour, minute: parts.minute, second: parts.second }
}

// 根据 IANA 时区求自然日午夜，而不是假定当前固定偏移也适用于历史日期。
function midnight(calendar: number) {
  let candidate = calendar
  for (let i = 0; i < 3; i++) {
    const part = zonedParts(candidate)
    const offset = utcCalendar(part.year, part.month, part.day, part.hour, part.minute, part.second) - candidate
    const next = calendar - offset
    if (next === candidate) break
    candidate = next
  }
  return candidate
}

export function dayStart(time: number, offset = 0) {
  if (!Number.isFinite(time)) return NaN
  const part = zonedParts(time)
  return midnight(utcCalendar(part.year, part.month, part.day + offset))
}

export function parseDay(value: string) {
  const match = /^(\d{4})-(\d\d)-(\d\d)$/.exec(value)
  if (!match) return NaN
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3])
  const calendar = utcCalendar(year, month, day), date = new Date(calendar)
  if (date.getUTCFullYear() !== year || date.getUTCMonth() + 1 !== month || date.getUTCDate() !== day) return NaN
  return midnight(calendar)
}

export function weekdayAndMinute(time: number) {
  const part = zonedParts(time)
  return { weekday: new Date(utcCalendar(part.year, part.month, part.day)).getUTCDay(), minute: part.hour * 60 + part.minute }
}
