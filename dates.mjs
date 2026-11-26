// A calendar date is represented by UTC midnight. Clock arguments are real UTC timestamps.
export const HOUR = 3_600_000
export const DAY = 24 * HOUR
export const MOSCOW_OFFSET = 3 * HOUR
export const MIN_DAY = Date.UTC(1900, 0, 1)
export const MAX_DAY = Date.UTC(2200, 11, 31)

export const iso = day => new Date(day).toISOString().slice(0, 10)
export const monthKey = day => iso(day).slice(0, 7)
export const validDay = day => Number.isInteger(day) && day % DAY === 0 && day >= MIN_DAY && day <= MAX_DAY

export function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN
  const date = Date.parse(value + 'T00:00:00Z')
  return validDay(date) && iso(date) === value ? date : NaN
}

export const today = (now = Date.now()) => Math.floor((now + MOSCOW_OFFSET) / DAY) * DAY

export function moveMonth(day, count) {
  const date = new Date(day)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + count, 1)
}

export const month = day => moveMonth(day, 0)

const holidays = new Map([
  ['01-01', 'Новогодние каникулы'], ['01-02', 'Новогодние каникулы'],
  ['01-03', 'Новогодние каникулы'], ['01-04', 'Новогодние каникулы'],
  ['01-05', 'Новогодние каникулы'], ['01-06', 'Новогодние каникулы'],
  ['01-07', 'Рождество Христово'], ['01-08', 'Новогодние каникулы'],
  ['02-23', 'День защитника Отечества'], ['03-08', 'Международный женский день'],
  ['05-01', 'Праздник Весны и Труда'], ['05-09', 'День Победы'],
  ['06-12', 'День России'], ['11-04', 'День народного единства'],
])

export const federalHoliday = day => holidays.get(iso(day).slice(5)) ?? null

// Five-day, 40-hour week. Actual transfers: Government resolutions 1466 / 1187.
// Explicit dates include replacement days for weekend holidays under Article 112.
const productionCalendar = {
  2026: {
    off: new Set(['01-09', '03-09', '05-11', '12-31']),
    working: new Set(),
    short: new Set(['04-30', '05-08', '06-11', '11-03']),
  },
  2027: {
    off: new Set(['02-22', '05-03', '05-10', '06-14', '11-05', '12-31']),
    working: new Set(['02-20']),
    short: new Set(['02-20', '04-30', '06-11', '11-03']),
  },
}

export function productionHours(day) {
  const rules = productionCalendar[new Date(day).getUTCFullYear()]
  if (!rules) return null
  let hours = 0
  for (let date = month(day), last = moveMonth(day, 1); date < last; date += DAY) {
    const key = iso(date).slice(5)
    const weekday = new Date(date).getUTCDay()
    if (rules.off.has(key) || holidays.has(key)) continue
    if ((weekday === 0 || weekday === 6) && !rules.working.has(key)) continue
    hours += rules.short.has(key) ? 7 : 8
  }
  return hours
}
