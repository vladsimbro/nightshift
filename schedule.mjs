import {DAY, HOUR, MAX_DAY, MIN_DAY, MOSCOW_OFFSET, federalHoliday, iso, month, moveMonth, today, validDay} from './dates.mjs'

export const SHIFT_HOURS = 12
export const PAID_HOURS = 10.5
export const ANCHOR = Date.UTC(2026, 10, 27)

// A shift starts at 20:00 Moscow time (17:00 UTC).
export const shiftStart = day => day + 20 * HOUR - MOSCOW_OFFSET
export const shiftEnd = day => shiftStart(day) + SHIFT_HOURS * HOUR
export const planned = day => (((day - ANCHOR) / DAY % 4 + 4) % 4) < 2

export function normalizeVacations(ranges) {
  const ordered = ranges.filter(([from, to]) => validDay(from) && validDay(to) && from <= to)
    .sort((a, b) => a[0] - b[0])
  const union = []
  for (const [from, to] of ordered) {
    const previous = union.at(-1)
    if (previous && from <= previous[1] + DAY) previous[1] = Math.max(to, previous[1])
    else union.push([from, to])
  }
  return union
}

export function removeVacationDay(ranges, day) {
  return ranges.flatMap(([from, to]) => {
    if (day < from || day > to) return [[from, to]]
    const result = []
    if (day > from) result.push([from, day - DAY])
    if (day < to) result.push([day + DAY, to])
    return result
  })
}

const covering = (day, ranges) => ranges.find(([from, to]) => from <= day && day <= to)
const isWork = status => status === 'work' || status === 'extra'

export function coveringUnion(day, union) {
  let low = 0
  let high = union.length
  while (low < high) {
    const middle = Math.floor((low + high) / 2)
    const [from, to] = union[middle]
    if (day < from) high = middle
    else if (day > to) low = middle + 1
    else return union[middle]
  }
}

function dateStatus(day, data, vacation = Boolean(covering(day, data.vacations))) {
  const override = data.overrides[iso(day)]
  if (override === 'sick') return 'sick'
  if (vacation) return 'vacation'
  if (planned(day)) return override === 'cancelled' ? 'cancelled' : 'work'
  return override === 'extra' ? 'extra' : 'rest'
}

export function dayInfo(day, data) {
  const status = dateStatus(day, data)
  return {
    status,
    work: isWork(status),
    planned: planned(day),
    morning: validDay(day - DAY) && isWork(dateStatus(day - DAY, data)),
    holiday: federalHoliday(day),
    override: data.overrides[iso(day)] ?? null,
  }
}

export function shiftState(now, data, vacations = normalizeVacations(data.vacations)) {
  const date = today(now)
  for (const day of [date - DAY, date]) {
    if (validDay(day) && shiftStart(day) <= now && now < shiftEnd(day)
      && isWork(dateStatus(day, data, Boolean(coveringUnion(day, vacations))))) {
      const from = shiftStart(day)
      const target = shiftEnd(day)
      return {status: 'active', shift: day, from, target, progress: (now - from) / (target - from)}
    }
  }

  function findShift(first, direction) {
    for (let day = first; validDay(day); day += direction * DAY) {
      const range = coveringUnion(day, vacations)
      if (range) {
        day = direction < 0 ? range[0] : range[1]
        continue
      }
      if (isWork(dateStatus(day, data, false))) return day
    }
    return null
  }

  const previous = findShift(Math.min(MAX_DAY, date - DAY), -1)
  const firstFuture = now < shiftStart(date) ? date : date + DAY
  const shift = findShift(Math.max(MIN_DAY, firstFuture), 1)
  const from = previous === null ? null : shiftEnd(previous)
  const target = shift === null ? null : shiftStart(shift)
  const status = validDay(date) ? dateStatus(date, data, Boolean(coveringUnion(date, vacations))) : 'rest'
  return {
    status: isWork(status) ? 'work' : status === 'cancelled' ? 'rest' : status,
    shift, from, target,
    progress: shiftProgress(now, from, target),
  }
}

export function shiftProgress(now, from, target) {
  if (from === null || target === null) return 0
  return Math.min(1, Math.max(0, (now - from) / (target - from)))
}

export function monthStats(day, data, now = Date.now(), vacations = normalizeVacations(data.vacations)) {
  const first = month(day)
  const last = moveMonth(first, 1)
  const result = {
    planned: 0, count: 0, extra: 0, completed: 0, remaining: 0, off: 0,
    vac: 0, paidVacationDays: 0, sick: 0, missed: 0, cancelled: 0,
    vacationMissed: 0, holidayHours: 0,
  }

  for (let date = first; date < last; date += DAY) {
    const isPlanned = planned(date)
    const status = dateStatus(date, data, Boolean(coveringUnion(date, vacations)))
    const work = isWork(status)
    if (isPlanned) result.planned++
    if (isPlanned && !work) result.missed++
    if (work) {
      result.count++
      if (status === 'extra') result.extra++
      if (shiftEnd(date) <= now) result.completed++
      else result.remaining++
      if (federalHoliday(date)) result.holidayHours += 4
      if (federalHoliday(date + DAY)) result.holidayHours += 8
    } else if (status === 'vacation') {
      result.vac++
      if (!federalHoliday(date)) result.paidVacationDays++
      if (isPlanned && data.overrides[iso(date)] !== 'cancelled') result.vacationMissed++
    } else if (status === 'sick') {
      result.sick++
    } else {
      result.off++
      if (status === 'cancelled') result.cancelled++
    }
  }

  return {
    ...result,
    hours: result.count * SHIFT_HOURS,
    paidHours: result.count * PAID_HOURS,
    workedHours: result.completed * SHIFT_HOURS,
    workedPaidHours: result.completed * PAID_HOURS,
    completion: result.count ? result.completed / result.count : 0,
  }
}
