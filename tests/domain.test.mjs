import assert from 'node:assert/strict'
import test from 'node:test'
import {
  ANCHOR, DAY, HOUR, MAX_DAY, MIN_DAY, dayInfo, federalHoliday, iso, month,
  monthSettings, monthStats, moveMonth, normalizeVacations, parseDate, payroll,
  planned, productionHours, removeVacationDay, roundMoney, shiftEnd, shiftStart,
  shiftState, today, vacationSummary, yearStats,
} from '../domain.mjs'
import {defaultData, exportData, importData, loadData, saveData, STORAGE_KEY} from '../storage.mjs'

const d = parseDate
const at = (date, time) => Date.parse(date + 'T' + time + ':00+03:00')
const november = d('2026-11-01')
const december = d('2026-12-01')
const january = d('2027-01-01')

function memoryStorage(values = {}) {
  const items = new Map(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]))
  return {
    getItem: key => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
  }
}

test('2/2 anchor and phase before and after month boundary', () => {
  assert.equal(ANCHOR, d('2026-11-27'))
  assert.deepEqual(Array.from({length: 8}, (_, i) => planned(ANCHOR + i * DAY)), [
    true, true, false, false, true, true, false, false,
  ])
  assert.equal(planned(d('2026-11-26')), false)
  assert.equal(planned(d('2026-11-23')), true)
})

test('calendar parsing rejects invalid values, supports leap years and month/year boundaries', () => {
  assert.equal(iso(d('2028-02-29')), '2028-02-29')
  for (const invalid of ['2027-02-29', '2100-02-29', '2026-11-31', '2026-13-01', '2026-1-01', '1899-12-31', '2201-01-01', null]) {
    assert.ok(Number.isNaN(d(invalid)))
  }
  assert.equal(d('1900-01-01'), MIN_DAY)
  assert.equal(d('2200-12-31'), MAX_DAY)
  assert.equal(month(d('2028-02-29')), d('2028-02-01'))
  assert.equal(moveMonth(d('2028-02-29'), 1), d('2028-03-01'))
  assert.equal(moveMonth(december, 1), january)
  assert.equal(moveMonth(january, -1), december)
})

test('Moscow clock rolls over three hours before UTC', () => {
  assert.equal(today(Date.parse('2026-11-27T20:59:59Z')), d('2026-11-27'))
  assert.equal(today(Date.parse('2026-11-27T21:00:00Z')), d('2026-11-28'))
  assert.equal(shiftStart(ANCHOR), at('2026-11-27', '20:00'))
  assert.equal(shiftEnd(ANCHOR), at('2026-11-28', '08:00'))
  assert.equal(shiftEnd(ANCHOR) - shiftStart(ANCHOR), HOUR * 12)
})

test('shift opens at 20:00 and closes at 08:00 across Moscow midnight', () => {
  const data = defaultData()
  assert.equal(shiftState(at('2026-11-27', '20:00') - 1, data).status, 'work')
  assert.equal(shiftState(at('2026-11-27', '20:00'), data).progress, 0)
  assert.equal(shiftState(at('2026-11-28', '02:00'), data).progress, 0.5)
  assert.equal(shiftState(at('2026-11-28', '08:00') - 1, data).shift, ANCHOR)
  const state = shiftState(at('2026-11-28', '08:00'), data)
  assert.equal(state.status, 'work')
  assert.equal(state.shift, d('2026-11-28'))
  assert.equal(state.from, shiftEnd(ANCHOR))
  assert.equal(state.target, at('2026-11-28', '20:00'))
})

test('overnight shift is attributed to its start date across calendar years', () => {
  const data = defaultData()
  data.overrides['2026-12-31'] = 'extra'
  const before = at('2027-01-01', '07:59')
  const finish = at('2027-01-01', '08:00')
  assert.equal(shiftState(before, data).shift, d('2026-12-31'))
  assert.equal(monthStats(december, data, finish).completed - monthStats(december, data, before).completed, 1)
  assert.equal(monthStats(january, data, finish).completed, 0)
})

test('vacation starts do not erase an overnight shift from the day before', () => {
  const data = defaultData()
  data.vacations.push([d('2026-11-28'), d('2026-11-28')])
  assert.equal(dayInfo(d('2026-11-28'), data).morning, true)
  assert.equal(shiftState(at('2026-11-28', '03:00'), data).status, 'active')
  assert.equal(shiftState(at('2026-11-28', '08:00'), data).status, 'vacation')
  assert.equal(shiftState(at('2026-11-28', '08:00'), data).shift, d('2026-12-01'))
})

test('overlapping vacation and year-spanning ranges count each day and missed shift once', () => {
  const data = defaultData()
  data.vacations.push([d('2026-12-29'), d('2027-01-05')], [d('2026-12-30'), d('2027-01-11')])
  assert.deepEqual(normalizeVacations(data.vacations), [[d('2026-12-29'), d('2027-01-11')]])
  const dec = monthStats(december, data)
  const jan = monthStats(january, data)
  assert.equal(dec.vac, 3)
  assert.equal(dec.paidVacationDays, 3)
  assert.equal(jan.vac, 11)
  assert.equal(jan.paidVacationDays, 3)
  const summaries = data.vacations.map(range => vacationSummary(range, data))
  assert.equal(summaries.reduce((value, row) => value + row.missed, 0), dec.vacationMissed + jan.vacationMissed)
  assert.equal(summaries.reduce((value, row) => value + row.effectiveDays, 0), 14)
})

test('removing one vacation day cuts every overlapping period and preserves remaining days', () => {
  const ranges = [[d('2026-11-27'), d('2026-11-29')], [d('2026-11-28'), d('2026-11-30')]]
  const result = removeVacationDay(ranges, d('2026-11-28'))
  assert.deepEqual(normalizeVacations(result), [[d('2026-11-27'), d('2026-11-27')], [d('2026-11-29'), d('2026-11-30')]])
  assert.equal(removeVacationDay([[ANCHOR, ANCHOR]], ANCHOR).length, 0)
})

test('vacation amounts and salary loss allocate exactly once across stored period summaries', () => {
  const data = defaultData()
  data.salary = 105_035
  data.months['2026-11'] = {vacPay: 1, vacDays: 3}
  data.vacations = [
    [d('2026-11-28'), d('2026-11-28')],
    [d('2026-11-27'), d('2026-11-27')],
    [d('2026-11-28'), d('2026-11-29')],
  ]
  const periods = data.vacations.map(range => vacationSummary(range, data))
  const pay = payroll(november, data)
  assert.deepEqual(periods.map(period => period.vacationPay), [0.33, 0.34, 0.33])
  assert.equal(roundMoney(periods.reduce((sum, period) => sum + period.vacationPay, 0)), pay.vacationPay)
  assert.equal(roundMoney(periods.reduce((sum, period) => sum + period.salaryLoss, 0)), pay.salaryLoss)
})

test('shift search skips a multi-century vacation and terminates at supported boundaries', () => {
  const data = defaultData()
  data.vacations.push([MIN_DAY, MAX_DAY])
  const state = shiftState(at('2026-11-27', '20:00'), data)
  assert.equal(state.status, 'vacation')
  assert.equal(state.shift, null)
  assert.equal(state.from, null)
  assert.equal(state.target, null)
  assert.equal(state.progress, 0)
  assert.equal(monthStats(january, data).count, 0)
})

test('cancelled, sick and extra shifts are local overrides without phase drift', () => {
  const data = defaultData()
  const baseline = monthStats(november, data)
  data.overrides['2026-11-27'] = 'cancelled'
  data.overrides['2026-11-28'] = 'sick'
  data.overrides['2026-11-29'] = 'extra'
  assert.equal(dayInfo(d('2026-11-27'), data).status, 'cancelled')
  assert.equal(dayInfo(d('2026-11-28'), data).status, 'sick')
  assert.equal(dayInfo(d('2026-11-29'), data).status, 'extra')
  assert.equal(dayInfo(d('2026-11-30'), data).status, 'rest')
  assert.equal(dayInfo(d('2026-12-01'), data).status, 'work')
  const result = monthStats(november, data)
  assert.equal(result.planned, baseline.planned)
  assert.equal(result.count, baseline.count - 1)
  assert.equal(result.cancelled, 1)
  assert.equal(result.sick, 1)
  assert.equal(result.extra, 1)
  delete data.overrides['2026-11-27']
  assert.equal(dayInfo(ANCHOR, data).status, 'work')
})

test('sickness takes precedence over vacation and canceled shifts add no duplicate base loss', () => {
  const data = defaultData()
  data.salary = 100_000
  data.overrides['2026-11-27'] = 'cancelled'
  data.overrides['2026-11-28'] = 'sick'
  const baseline = payroll(november, data)
  data.vacations.push([d('2026-11-27'), d('2026-11-28')])
  const result = payroll(november, data)
  assert.equal(result.missed, 2)
  assert.equal(result.vac, 1)
  assert.equal(result.sick, 1)
  assert.equal(result.vacationMissed, 0)
  assert.equal(result.base, baseline.base)
  assert.equal(result.salaryLoss, 0)
})

test('night and day physical hours count by completed shifts while active shift remains to finish', () => {
  const data = defaultData()
  const active = payroll(november, data, at('2026-11-28', '01:00'))
  const after = payroll(november, data, at('2026-11-28', '08:00'))
  assert.equal(after.completed, active.completed + 1)
  assert.equal(after.remaining, active.remaining - 1)
  assert.equal(after.workedHours, active.workedHours + 12)
  assert.equal(after.workedPaidHours, active.workedPaidHours + 10.5)
  assert.equal(after.workedNightHours, active.workedNightHours + 6)
  assert.equal(after.hours, active.hours)
})

test('production calendar includes 2026 and 2027 transfers and shortened workdays', () => {
  assert.equal(productionHours(d('2026-01-01')), 120)
  assert.equal(productionHours(november), 159)
  assert.equal(productionHours(december), 176)
  assert.equal(productionHours(january), 120)
  assert.equal(productionHours(d('2027-02-01')), 151)
  assert.equal(productionHours(d('2027-04-01')), 175)
  for (const year of [2026, 2027]) {
    assert.equal(Array.from({length: 12}, (_, i) => productionHours(Date.UTC(year, i, 1))).reduce((a, b) => a + b), 1972)
  }
  assert.equal(productionHours(d('2028-02-01')), null)
})

test('true holidays affect paid vacation and split work hours at midnight', () => {
  const data = defaultData()
  const yearEnd = d('2026-12-31')
  const newYear = d('2027-01-01')
  assert.ok(federalHoliday(newYear))
  assert.equal(federalHoliday(yearEnd), null)
  assert.equal(federalHoliday(d('2027-02-22')), null)
  data.overrides['2027-01-01'] = 'extra'
  data.overrides['2027-01-02'] = 'extra'
  const opened = monthStats(january, data)
  data.vacations.push([newYear, d('2027-01-01')])
  assert.equal(monthStats(january, data).holidayHours, opened.holidayHours - 12)
  assert.equal(monthStats(january, data).paidVacationDays, 0)

  const before = monthStats(december, data).holidayHours
  if (planned(yearEnd)) data.overrides['2026-12-31'] = 'cancelled'
  else data.overrides['2026-12-31'] = 'extra'
  assert.equal(Math.abs(monthStats(december, data).holidayHours - before), 8)
})

test('full regular schedule preserves salary in every norm method and different month lengths', () => {
  const data = defaultData()
  data.salary = 100_000
  const shortMonth = d('2027-02-01')
  for (const method of ['schedule', 'production', 'manual']) {
    data.normMethod = method
    data.months['2026-12'] = {manualHours: 160}
    data.months['2027-02'] = {manualHours: 170}
    assert.equal(payroll(december, data).base, data.salary)
    assert.equal(payroll(shortMonth, data).base, data.salary)
  }
})

test('extra shift increments hours, base-rate compensation and night premium exactly once', () => {
  const data = defaultData()
  data.salary = 100_000
  const baseline = payroll(november, data)
  data.overrides['2026-11-29'] = 'extra'
  const pay = payroll(november, data)
  assert.equal(pay.planned, baseline.planned)
  assert.equal(pay.base, data.salary)
  assert.equal(pay.paidHours - baseline.paidHours, 10.5)
  assert.equal(pay.nightHours - baseline.nightHours, 6)
  assert.equal(pay.extraShiftPay, roundMoney(pay.rate * 10.5))
  assert.equal(pay.nightPay, roundMoney(pay.rate * pay.nightHours * 0.2))
})

test('vacation reduction follows chosen rate, with zero base for an entirely missed month', () => {
  const data = defaultData()
  data.salary = 99_000
  data.vacations.push([ANCHOR, ANCHOR])
  data.months['2026-11'] = {manualHours: 110}
  for (const method of ['schedule', 'production', 'manual']) {
    data.normMethod = method
    const pay = payroll(november, data)
    assert.equal(pay.base, roundMoney(data.salary - pay.rate * 10.5))
    assert.equal(pay.salaryLoss, roundMoney(pay.rate * 10.5))
  }
  data.vacations = [[november, d('2026-11-30')]]
  assert.equal(payroll(november, data).base, 0)
})

test('missing hours assumptions flag partial totals rather than inventing a rate', () => {
  const data = defaultData()
  data.salary = 99_000
  data.normMethod = 'manual'
  data.vacations.push([ANCHOR, ANCHOR])
  const pay = payroll(november, data)
  assert.equal(pay.base, null)
  assert.equal(pay.rate, null)
  assert.equal(pay.nightPay, null)
  assert.equal(pay.missingHoursBasis, true)
  assert.equal(pay.incomplete, true)
})

test('manual norms below a hundredth of an hour and unsafe totals do not overflow the forecast', () => {
  const data = defaultData()
  data.normMethod = 'manual'
  data.salary = 100_000_000
  data.months['2026-11'] = {manualHours: 1e-300}
  const incomplete = payroll(november, data)
  assert.equal(incomplete.rate, null)
  assert.equal(incomplete.missingHoursBasis, true)
  assert.ok(Number.isFinite(incomplete.net))
  assert.throws(() => exportData(data))
  data.months['2026-11'].manualHours = Infinity
  assert.equal(payroll(november, data).rate, null)
  data.months['2026-11'].manualHours = 0
  assert.equal(payroll(november, data).rate, null)
  assert.doesNotThrow(() => exportData(data))
  data.months['2026-11'].manualHours = 0.01
  assert.equal(payroll(november, data).rate, 10_000_000_000)
  const allRest = Array.from({length: 30}, (_, index) => november + index * DAY).filter(date => !planned(date))
  data.overrides = Object.fromEntries(allRest.map(date => [iso(date), 'extra']))
  data.nightRate = 1000
  data.nightHours = 8
  Object.assign(data.months['2026-11'], {overtimeHours: 744, overtimeRate: 10})
  const unsafe = payroll(november, data)
  assert.equal(unsafe.rate, null)
  assert.equal(unsafe.incomplete, true)
  assert.ok(Number.isFinite(unsafe.net))
})

test('vacation pay uses entered earnings or actual override, absent history stays unknown', () => {
  const data = defaultData()
  data.salary = 200_000
  data.vacations.push([d('2027-01-07'), d('2027-01-10')])
  assert.equal(payroll(january, data).days, 2)
  assert.equal(payroll(january, data).vacationPay, null)
  assert.equal(payroll(january, data).missingVacationBasis, true)
  data.months['2027-01'] = {average: 58_600}
  assert.equal(payroll(january, data).vacationPay, 4_000)
  data.months['2027-01'].vacDays = 1
  assert.equal(payroll(january, data).vacationPay, 2_000)
  data.months['2027-01'].vacPay = 0
  assert.equal(payroll(january, data).vacationPay, 0)
})

test('monthly gross sums rounded lines and net keeps cash receipts separate', () => {
  const data = defaultData()
  data.salary = 100_000.005
  data.nightRate = 25
  data.nightHours = 6.5
  data.months['2026-11'] = {bonus: 20.005, overtimeHours: 3, overtimeRate: 2, additions: 50.005, holidayPay: 20, deduct: 10.005, received: 50_000}
  const pay = payroll(november, data)
  assert.equal(pay.base, 100_000.01)
  assert.equal(pay.premium, 20.01)
  assert.equal(pay.nightPay, roundMoney(pay.rate * pay.count * 6.5 * 0.25))
  assert.equal(pay.overtimePay, roundMoney(pay.rate * 3 * 2))
  assert.equal(pay.gross, roundMoney(pay.base + pay.premium + pay.nightPay + pay.overtimePay + pay.additions + pay.holidayPay))
  assert.equal(pay.tax, roundMoney(pay.gross * 0.13))
  assert.equal(pay.net, roundMoney(pay.gross - pay.tax - pay.deduct))
  assert.equal(pay.received, 50_000)
  assert.equal(roundMoney(1.005), 1.01)
})

test('year analytics retains per-month settings and twelve ordered months', () => {
  const data = defaultData()
  data.months['2027-01'] = {bonus: 100, received: 0}
  const year = yearStats(2027, data, at('2027-06-01', '12:00'))
  assert.equal(year.length, 12)
  assert.equal(year[0].premium, 100)
  assert.equal(year[0].received, 0)
  assert.equal(year[0].completion, 1)
  assert.equal(year[1].premium, 0)
  assert.equal(year[1].received, null)
  assert.equal(year[11].day, d('2027-12-01'))
  assert.equal(year[11].completion, 0)
})

test('legacy migration preserves modern and previous monthly records and source keys', () => {
  const storage = memoryStorage({
    'nightshift.vacation.v1': [[ANCHOR, ANCHOR + DAY]],
    'nightshift.salary.v1': {salary: '87000.25', nightHours: 0},
    'nightshift.monthpay.v1': {
      '2026-11': {bonus: 400, vacPay: 1200, deduct: 3},
      '2026-12': {bonus: 800, vacPay: 0},
    },
    'nightshift.salarymonths.v1': {
      '2026-11': {bonus: 900, vacPay: 0, average: 60_000, vacDays: 2, deduct: 10},
    },
  })
  const {data, error} = loadData(storage)
  assert.equal(error, null)
  assert.equal(data.salary, 87_000.25)
  assert.equal(data.nightHours, 0)
  assert.deepEqual(data.vacations, [[ANCHOR, ANCHOR + DAY]])
  assert.equal(monthSettings(data, november).bonus, 900)
  assert.equal(monthSettings(data, november).vacPay, 0)
  assert.equal(monthSettings(data, november).average, 60_000)
  assert.equal(monthSettings(data, november).vacDays, 2)
  assert.equal(monthSettings(data, november).deduct, 10)
  assert.equal(monthSettings(data, december).bonus, 800)
  assert.equal(monthSettings(data, december).vacPay, null)
  assert.ok(storage.getItem(STORAGE_KEY))
  assert.ok(storage.getItem('nightshift.salary.v1'))
  assert.deepEqual(loadData(storage).data, data)
})

test('versioned save, reload and backup round-trip all data categories', () => {
  const data = defaultData()
  data.salary = 1_000
  data.nightHours = 2.25
  data.normMethod = 'manual'
  data.vacations.push([ANCHOR, ANCHOR + 4 * DAY])
  data.overrides['2026-11-30'] = 'extra'
  data.overrides['2026-12-04'] = 'sick'
  data.months['2026-11'] = {bonus: 1000, received: 970, manualHours: 145}
  data.preferences.motion = 'reduced'
  const storage = memoryStorage()
  saveData(data, storage)
  assert.deepEqual(loadData(storage).data, data)
  assert.deepEqual(importData(exportData(data)), data)
  assert.deepEqual(importData('\uFEFF' + exportData(data)), data)
})

test('backup validation rejects invalid schema, override, range, key and currency', () => {
  for (const bad of ['bad json', '{}', '{"app":"nightshift","version":3,"data":{}}']) {
    assert.throws(() => importData(bad))
  }
  const invalid = [
    {overrides: {'2027-02-29': 'sick'}},
    {overrides: {'2026-11-30': 'work'}},
    {vacations: [[ANCHOR + DAY, ANCHOR]]},
    {months: {'2027-13': {bonus: 800}}},
    {months: {'2026-11': {bonus: '800'}}},
    {months: {'2026-11': {manualHours: 745}}},
    {salary: -1},
    {preferences: {motion: ['reduced']}},
  ]
  for (const patch of invalid) {
    const bad = {app: 'nightshift', version: 2, data: {...defaultData(), ...patch}}
    assert.throws(() => importData(JSON.stringify(bad)))
  }
})

test('unavailable storage and broken JSON report errors without overwriting files', () => {
  const storage = memoryStorage({'nightshift.salary.v1': {salary: 1300}})
  storage.setItem(STORAGE_KEY, 'broken json')
  const result = loadData(storage)
  assert.ok(result.error instanceof Error)
  assert.equal(result.data.salary, 1300)
  assert.equal(storage.getItem(STORAGE_KEY), 'broken json')

  const denied = {
    getItem() { throw new Error('storage blocked') },
    setItem() { throw new Error('storage blocked') },
  }
  assert.ok(loadData(denied).error instanceof Error)
  assert.throws(() => saveData(defaultData(), denied))
})
