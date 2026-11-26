import {DAY, federalHoliday, iso, month, monthKey, moveMonth, productionHours} from './dates.mjs'
import {PAID_HOURS, coveringUnion, monthStats, normalizeVacations, planned} from './schedule.mjs'

export const TAX_RATE = 13
export const MIN_MANUAL_HOURS = 0.01

export const monthDefaults = Object.freeze({
  bonus: 0,
  vacPay: null,
  average: null,
  vacDays: null,
  deduct: 0,
  manualHours: null,
  overtimeHours: 0,
  overtimeRate: 1.5,
  additions: 0,
  received: null,
  holidayPay: 0,
})

export function monthSettings(data, day) {
  return {...monthDefaults, ...data.months[monthKey(day)]}
}

// Store input amounts in rubles, compute and sum calculated line items in kopecks.
const cents = value => Math.round((value + Math.abs(value) * Number.EPSILON) * 100)
export const roundMoney = value => cents(value) / 100

function baseSalary(salary, planned, missed, rate) {
  if (!planned || missed === planned) return 0
  if (!missed) return salary
  if (rate === null) return null
  return Math.max(0, salary - missed * PAID_HOURS * rate)
}

export function payroll(day, data, now = Date.now(), vacations) {
  const stats = monthStats(day, data, now, vacations)
  const settings = monthSettings(data, day)
  const planHours = stats.planned * PAID_HOURS
  const normHours = {
    schedule: () => planHours,
    production: () => productionHours(day),
    manual: () => settings.manualHours,
  }[data.normMethod]()
  const nightHours = stats.count * data.nightHours
  const days = settings.vacDays ?? stats.paidVacationDays
  const missingVacationBasis = days > 0 && settings.average === null && settings.vacPay === null
  const vacation = settings.vacPay ?? (days === 0 ? 0 : settings.average === null ? null : settings.average / 29.3 * days)
  const proposedRate = Number.isFinite(normHours) && normHours >= MIN_MANUAL_HOURS ? data.salary / normHours : null
  const hourlyUnits = nightHours * data.nightRate / 100 + stats.extra * PAID_HOURS + settings.overtimeHours * settings.overtimeRate
  const fixedAccrual = data.salary + settings.bonus + settings.holidayPay + settings.additions + (vacation ?? 0)
  const maximumAccrual = fixedAccrual + (proposedRate ?? 0) * hourlyUnits
  // Reserve one kopeck per line for rounding before summing.
  const rate = Number.isFinite(proposedRate) && Number.isSafeInteger(cents(maximumAccrual) + 8) ? proposedRate : null
  const base = baseSalary(data.salary, stats.planned, stats.missed, rate)
  const missingHoursBasis = rate === null
  const vacationPay = vacation === null ? null : roundMoney(vacation)
  const basePay = base === null ? null : roundMoney(base)
  const nightPay = rate === null ? null : roundMoney(rate * nightHours * data.nightRate / 100)
  const extraShiftPay = rate === null ? null : roundMoney(rate * stats.extra * PAID_HOURS)
  const overtimePay = rate === null && settings.overtimeHours > 0
    ? null
    : roundMoney((rate ?? 0) * settings.overtimeHours * settings.overtimeRate)
  const premium = roundMoney(settings.bonus)
  const holidayPay = roundMoney(settings.holidayPay)
  const additions = roundMoney(settings.additions)
  const deduct = roundMoney(settings.deduct)
  const grossCents = [basePay, premium, nightPay, vacationPay, holidayPay, additions, overtimePay, extraShiftPay]
    .reduce((sum, amount) => sum + cents(amount ?? 0), 0)
  const taxCents = Math.floor(grossCents / 100) * TAX_RATE + Math.round(grossCents % 100 * TAX_RATE / 100)
  const withoutVacation = baseSalary(data.salary, stats.planned, stats.missed - stats.vacationMissed, rate)
  return {
    ...stats, day: month(day), planHours, rate, normHours,
    base: basePay, premium, nightHours, nightPay, days, vacationPay,
    salaryLoss: base === null || withoutVacation === null ? null : (cents(withoutVacation) - cents(basePay)) / 100,
    overtimePay, holidayPay, extraShiftPay, additions,
    gross: grossCents / 100,
    tax: taxCents / 100,
    deduct,
    net: (grossCents - taxCents - cents(deduct)) / 100,
    received: settings.received,
    workedNightHours: stats.completed * data.nightHours,
    overtimeHours: settings.overtimeHours,
    missingVacationBasis, missingHoursBasis,
    incomplete: missingVacationBasis || missingHoursBasis,
  }
}

export function vacationSummary(range, data) {
  const [from, to] = range
  // Attribute overlapping dates to the first saved period so its money and
  // cancelled shifts aren't shown twice across period summaries.
  const index = data.vacations.indexOf(range)
  const result = {days: (to - from) / DAY + 1, effectiveDays: 0, paidDays: 0, missed: 0, vacationPay: 0, salaryLoss: 0}
  for (let earlier = 0; earlier < index; earlier++) {
    const [start, end] = data.vacations[earlier]
    if (start <= from && end >= to) return result
  }
  const preceding = normalizeVacations(index < 0 ? [] : data.vacations.slice(0, index))
  if (coveringUnion(from, preceding)?.[1] >= to) return result
  const vacations = normalizeVacations(data.vacations)
  for (let cursor = month(from); cursor <= to; cursor = moveMonth(cursor, 1)) {
    let effectiveDays = 0
    let paidDays = 0
    let missed = 0
    let earlierDays = 0
    let earlierPaidDays = 0
    let earlierMissed = 0
    for (let day = cursor, last = moveMonth(cursor, 1); day < last; day += DAY) {
      const override = data.overrides[iso(day)]
      if (override === 'sick') continue
      const isPaid = !federalHoliday(day)
      const isMissed = planned(day) && override !== 'cancelled'
      if (coveringUnion(day, preceding)) {
        earlierDays++
        earlierPaidDays += Number(isPaid)
        earlierMissed += Number(isMissed)
      } else if (day >= from && day <= to) {
        effectiveDays++
        paidDays += Number(isPaid)
        missed += Number(isMissed)
      }
    }
    if (!effectiveDays) continue
    result.effectiveDays += effectiveDays
    result.paidDays += paidDays
    result.missed += missed

    const pay = payroll(cursor, data, 0, vacations)
    const basis = pay.paidVacationDays || pay.vac
    const paidShare = pay.paidVacationDays ? paidDays : effectiveDays
    const earlierPaidShare = pay.paidVacationDays ? earlierPaidDays : earlierDays
    if (pay.vacationPay === null && paidShare) result.vacationPay = null
    else if (result.vacationPay !== null && basis) {
      result.vacationPay += splitCents(pay.vacationPay ?? 0, earlierPaidShare, paidShare, basis)
    }

    if (pay.salaryLoss === null && missed) result.salaryLoss = null
    else if (result.salaryLoss !== null && pay.vacationMissed) {
      result.salaryLoss += splitCents(pay.salaryLoss ?? 0, earlierMissed, missed, pay.vacationMissed)
    }
  }
  if (result.vacationPay !== null) result.vacationPay /= 100
  if (result.salaryLoss !== null) result.salaryLoss /= 100
  return result
}

function splitCents(total, preceding, current, count) {
  // A cumulative share assigns fractional kopecks without duplicating or
  // losing them when the period amounts are added back up.
  return cents(total * (preceding + current) / count) - cents(total * preceding / count)
}

export function yearStats(year, data, now = Date.now()) {
  const vacations = normalizeVacations(data.vacations)
  return Array.from({length: 12}, (_, index) => payroll(Date.UTC(year, index, 1), data, now, vacations))
}
