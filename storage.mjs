import {MIN_MANUAL_HOURS, monthDefaults, parseDate, validDay} from './domain.mjs'

export const STORAGE_KEY = 'nightshift.data.v2'
export const BACKUP_LIMIT = 5_000_000
export const OVERRIDES = Object.freeze(['extra', 'cancelled', 'sick'])
export const NORM_METHODS = Object.freeze(['schedule', 'production', 'manual'])
export const MONEY_MAX = 100_000_000

const LEGACY = {
  vacations: 'nightshift.vacation.v1',
  salary: 'nightshift.salary.v1',
  previous: 'nightshift.monthpay.v1',
  monthly: 'nightshift.salarymonths.v1',
}

export function defaultData() {
  return {
    salary: 0,
    nightHours: 6,
    nightRate: 20,
    normMethod: 'schedule',
    vacations: [],
    overrides: {},
    months: {},
    preferences: {},
  }
}

const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value)
const isMonthKey = value => /^\d{4}-\d{2}$/.test(value) && validDay(parseDate(value + '-01'))
const validAmount = (value, maximum, minimum = 0) =>
  typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum

const legacyAmount = (value, maximum = MONEY_MAX, fallback = 0) => {
  if (value === null || value === undefined || value === '') return fallback
  if (typeof value !== 'string' && typeof value !== 'number') return fallback
  const number = Number(value)
  return Number.isFinite(number) ? Math.min(maximum, Math.max(0, number)) : fallback
}

function legacyMonth(current, previous) {
  if (!isRecord(current)) {
    const entry = isRecord(previous) ? previous : {}
    const vacPay = legacyAmount(entry.vacPay)
    return {
      ...monthDefaults,
      bonus: legacyAmount(entry.bonus),
      vacPay: vacPay > 0 ? vacPay : null,
      deduct: legacyAmount(entry.deduct),
    }
  }
  return {
    ...monthDefaults,
    bonus: legacyAmount(current.bonus),
    vacPay: legacyAmount(current.vacPay, MONEY_MAX, null),
    average: legacyAmount(current.average, MONEY_MAX, null),
    vacDays: legacyAmount(current.vacDays, 31, null),
    deduct: legacyAmount(current.deduct),
  }
}

function migrateLegacy(values) {
  const salary = isRecord(values.salary) ? values.salary : {}
  const recent = isRecord(values.monthly) ? values.monthly : {}
  const previous = isRecord(values.previous) ? values.previous : {}
  const months = Object.fromEntries([...new Set([...Object.keys(recent), ...Object.keys(previous)])]
    .filter(isMonthKey)
    .map(key => [key, legacyMonth(recent[key], previous[key])]))
  const data = {
    ...defaultData(),
    salary: legacyAmount(salary.salary),
    nightHours: legacyAmount(salary.nightHours, 8, 6),
    months,
  }
  if (Array.isArray(values.vacations)) {
    data.vacations = values.vacations.flatMap(range => {
      if (!Array.isArray(range)) return []
      const [from, to] = range
      return validDay(from) && validDay(to) && from <= to ? [[from, to]] : []
    })
  }
  return data
}

export function loadData(storage) {
  let error = null
  let hasLegacy = false
  const legacy = {}
  try {
    storage ??= globalThis.localStorage
    const modern = storage.getItem(STORAGE_KEY)
    if (modern !== null) {
      try {
        return {data: importData(modern), error: null}
      } catch (failure) {
        error = failure
      }
    }
    for (const [name, key] of Object.entries(LEGACY)) {
      try {
        const text = storage.getItem(key)
        if (text !== null) {
          hasLegacy = true
          legacy[name] = JSON.parse(text)
        }
      } catch (failure) {
        error ??= failure
      }
    }
  } catch (failure) {
    error ??= failure
  }

  const data = migrateLegacy(legacy)
  if (hasLegacy && !error) {
    try {
      saveData(data, storage)
    } catch (failure) {
      error = failure
    }
  }
  return {data, error}
}

const monthFields = {
  bonus: [MONEY_MAX, false],
  vacPay: [MONEY_MAX, true],
  average: [MONEY_MAX, true],
  vacDays: [31, true],
  deduct: [MONEY_MAX, false],
  manualHours: [744, true, MIN_MANUAL_HOURS],
  overtimeHours: [744, false],
  overtimeRate: [10, false],
  additions: [MONEY_MAX, false],
  received: [MONEY_MAX, true],
  holidayPay: [MONEY_MAX, false],
}

function validMonth(value) {
  return isRecord(value) && Object.entries(value).every(([key, amount]) => {
    if (!Object.hasOwn(monthFields, key)) return false
    const [max, nullable, min = 0] = monthFields[key]
    return amount === null ? nullable : validAmount(amount, max, amount === 0 ? 0 : min)
  })
}

function validPreferences(value) {
  return isRecord(value) && Object.entries(value).every(([key, setting]) =>
    /^[a-zA-Z][a-zA-Z\d_-]{0,63}$/.test(key)
    && (typeof setting === 'boolean' || Number.isFinite(setting) || (typeof setting === 'string' && setting.length <= 256)))
}

function validateData(data) {
  if (!isRecord(data)) return false
  const keys = Object.keys(defaultData())
  if (Object.keys(data).length !== keys.length || keys.some(key => !Object.hasOwn(data, key))) return false
  return validAmount(data.salary, MONEY_MAX)
    && validAmount(data.nightHours, 8)
    && validAmount(data.nightRate, 1000)
    && NORM_METHODS.includes(data.normMethod)
    && Array.isArray(data.vacations)
    && data.vacations.every(range => Array.isArray(range) && range.length === 2
      && validDay(range[0]) && validDay(range[1]) && range[0] <= range[1])
    && isRecord(data.overrides)
    && Object.entries(data.overrides).every(([key, value]) => validDay(parseDate(key)) && OVERRIDES.includes(value))
    && isRecord(data.months)
    && Object.entries(data.months).every(([key, value]) => isMonthKey(key) && validMonth(value))
    && validPreferences(data.preferences)
}

export function exportData(data) {
  if (!validateData(data)) throw new Error('Не удалось проверить данные Nightshift.')
  const text = JSON.stringify({app: 'nightshift', version: 2, data})
  if (text.length > BACKUP_LIMIT) throw new Error('Резервная копия превышает допустимый размер.')
  return text
}

export function importData(text) {
  if (typeof text !== 'string' || text.length > BACKUP_LIMIT) throw new Error('Резервная копия превышает допустимый размер.')
  let root
  try {
    root = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('Файл не содержит корректный JSON.')
  }
  if (!isRecord(root) || root.app !== 'nightshift' || root.version !== 2) {
    throw new Error('Формат или версия резервной копии не поддерживаются.')
  }
  if (!validateData(root.data)) throw new Error('В резервной копии есть некорректные данные.')
  return root.data
}

export function saveData(data, storage = globalThis.localStorage) {
  storage.setItem(STORAGE_KEY, exportData(data))
}
