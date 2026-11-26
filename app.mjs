import {
  DAY, MIN_DAY, MAX_DAY, iso, parseDate, today, month, moveMonth, monthKey,
  dayInfo, shiftState, shiftProgress, payroll, vacationSummary, yearStats, monthSettings, removeVacationDay,
} from './domain.mjs';
import { BACKUP_LIMIT, loadData, saveData, exportData, importData } from './storage.mjs';
import './register-sw.mjs';

const $ = id => document.getElementById(id);
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const money = new Intl.NumberFormat('ru-RU', { style: 'currency', currency: 'RUB', maximumFractionDigits: 2, minimumFractionDigits: 0 });
const number = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 2 });
const rub = value => value == null ? '—' : money.format(value);
const digits = value => number.format(value);
const hours = value => value == null ? '—' : `${digits(value)} ч`;
const dateText = options => new Intl.DateTimeFormat('ru-RU', { timeZone: 'UTC', ...options });
const monthFormat = dateText({ month: 'long', year: 'numeric' });
const shortDate = dateText({ day: 'numeric', month: 'long' });
const fullDate = dateText({ weekday: 'long', day: 'numeric', month: 'long' });
const longDate = dateText({ day: 'numeric', month: 'short', year: 'numeric' });
const weekDay = dateText({ weekday: 'long' });
const monthOnly = dateText({ month: 'short' });
const cap = text => text.charAt(0).toUpperCase() + text.slice(1);
const monthTitle = day => cap(monthFormat.format(day));
const rangeTitle = ([from, to]) => from === to ? longDate.format(from) : `${longDate.format(from)} — ${longDate.format(to)}`;

const screens = ['overview', 'calendar', 'payroll', 'analytics', 'settings'];
const dayLabels = { work: 'Ночная смена', extra: 'Доп. смена', rest: 'Выходной', vacation: 'Отпуск', sick: 'Больничный', cancelled: 'Смена отменена' };
const heroLabels = {
  active: ['Смена идёт', 'Идёт рабочая смена', 'work'],
  work: ['Рабочий день', 'Сегодня на работу', 'work'],
  rest: ['Время отдыха', 'Сегодня выходной', 'rest'],
  vacation: ['Отпуск', 'Ты в отпуске', 'vacation'],
  sick: ['Больничный', 'Сегодня больничный', 'sick'],
};
const fields = {
  salary: { label: 'Оклад до налога', unit: '₽' },
  bonus: { label: 'Премия до налога', unit: '₽' },
  nightHours: { label: 'Ночных часов за смену', unit: 'ч', max: 8, global: true },
  nightRate: { label: 'Ночная надбавка', unit: '%', max: 1000, global: true },
  manualHours: { label: 'Ручная норма за месяц', unit: 'ч', max: 744, optional: true },
  vacPay: { label: 'Фактические отпускные до налога', unit: '₽', optional: true },
  average: { label: 'Средний месячный заработок', unit: '₽', optional: true },
  vacDays: { label: 'Оплачиваемых дней отпуска', unit: 'дн.', max: 31, step: 1, optional: true },
  overtimeHours: { label: 'Переработки за месяц', unit: 'ч', max: 744 },
  overtimeRate: { label: 'Коэффициент переработок', max: 10 },
  holidayPay: { label: 'Доплата за работу в праздники', unit: '₽' },
  additions: { label: 'Дополнительные выплаты', unit: '₽' },
  deduct: { label: 'Прочие вычеты после налога', unit: '₽' },
  received: { label: 'Денежные поступления за месяц', unit: '₽', optional: true },
};
const defaultMetric = 'net';
const metrics = {
  net: ['Прогноз на руки', rub], paidHours: ['Оплачиваемые часы', hours],
  nightPay: ['Ночные надбавки', rub], received: ['Фактические поступления', rub],
};
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let { data, error: storageError } = loadData();
let date = today();
let selected = date;
let view = month(date);
let year = new Date(date).getUTCFullYear();
let chartMetric = defaultMetric;
let chartIndex = new Date(date).getUTCMonth();
let screen;
let timer;
let lastStatus;
let liveShift;
let lastTickTime;
let focusBeforeDialog;
let dialogAction;
let lastResult;
let numberMotion;
let noticeTimer;
let noticeFrame;

function setText(id, value) {
  const element = $(id);
  if (element && element.textContent !== String(value)) element.textContent = value;
}

function storageWarning() {
  setText('storage-warning', storageError ? 'Браузер не смог прочитать или сохранить данные. Проверь доступ к хранилищу и скачай резервную копию.' : '');
}

function save() {
  try {
    saveData(data);
    storageError = false;
  } catch {
    storageError = true;
  }
  storageWarning();
  return !storageError;
}

function notify(message) {
  clearTimeout(noticeTimer);
  cancelAnimationFrame(noticeFrame);
  setText('notice', '');
  noticeFrame = requestAnimationFrame(() => setText('notice', message));
  noticeTimer = setTimeout(() => setText('notice', ''), 6000);
}

function pageHeader(title, description, actions = '') {
  return `<header class="page-header"><div><h1 class="page-title" tabindex="-1">${title}</h1><p class="page-description">${description}</p></div>${actions}</header>`;
}

function button(label, attrs = '', variant = 'secondary', glyph = '') {
  return `<button class="button ${variant}" type="button" ${attrs}>${glyph ? icon(glyph) : ''}${label}</button>`;
}

function panel(title, content, description = '', attrs = '') {
  return `<section class="panel" ${attrs}><div class="panel-header"><div><h2 class="panel-title">${title}</h2>${description ? `<p class="panel-description">${description}</p>` : ''}</div></div><div class="panel-body">${content}</div></section>`;
}

function listRow(title, description, meta, glyph, tone = '') {
  return `<div class="list-row"><span class="list-emblem" data-tone="${tone}">${icon(glyph)}</span><span class="list-copy"><strong class="list-title">${title}</strong><small class="list-description">${description}</small></span>${meta ? `<span class="list-meta">${meta}</span>` : ''}</div>`;
}

function metric(label, value, note, glyph, tone = '') {
  return `<div class="metric" data-tone="${tone}"><span class="metric-icon">${icon(glyph)}</span><span class="metric-label">${label}</span><strong class="metric-value">${value}</strong><span class="metric-note">${note}</span></div>`;
}

function updateOverview() {
  const now = Date.now();
  const stats = payroll(date, data, now);
  const forecast = payroll(moveMonth(date, 1), data, now);
  setText('overview-date', cap(fullDate.format(date)));
  setText('header-date', cap(fullDate.format(date)));
  $('overview-metrics').innerHTML = [
    metric('Смены в этом месяце', digits(stats.count), `Осталось ${digits(stats.remaining)} · завершено ${digits(stats.completed)}`, 'calendar'),
    metric('Часы по графику', hours(stats.hours), `${hours(stats.paidHours)} оплачивается`, 'clock'),
    metric('Выходные', digits(stats.off), stats.vac ? `Отпуск · ${stats.vac} дн.` : 'Дни без новой смены', 'sun', 'rest'),
  ].join('');
  const agenda = Array.from({ length: 7 }, (_, index) => {
    const day = date + index * DAY;
    const info = dayInfo(day, data);
    const name = index === 0 ? 'Сегодня' : index === 1 ? 'Завтра' : cap(weekDay.format(day));
    const description = info.work
      ? (info.morning ? '08:00 финиш · 20:00 старт' : '20:00 — 08:00 следующего дня')
      : info.morning ? 'Утренняя смена до 08:00' : 'Без новой смены';
    return listRow(`${name} · ${dayLabels[info.status]}`, description, shortDate.format(day), info.work ? 'moon' : 'sun', info.status);
  }).join('');
  $('overview-agenda').innerHTML = panel('Ближайшие дни', `<div class="list">${agenda}</div>`, 'На неделю вперёд');
  const noInputs = stats.gross === 0 && !data.salary;
  $('overview-pay').innerHTML = panel('Зарплата за месяц', `
    <p class="amount amount-large ${noInputs ? 'empty-amount' : ''}" data-net="${stats.net}">${noInputs ? '—' : rub(stats.net)}</p>
    <p class="muted">${noInputs ? 'Укажи оклад, чтобы получить прогноз.' : stats.incomplete ? 'Частичный прогноз на руки' : 'Прогноз на руки за текущий месяц'}</p>
    <div class="overview-forecast">${listRow('Следующий месяц', monthTitle(moveMonth(date, 1)) + (forecast.incomplete ? ' · частичный прогноз' : ''), noInputs && !forecast.gross ? '—' : rub(forecast.net), 'analytics', 'rest')}</div>
    <a class="button secondary" href="#payroll" data-action="current-payroll">${noInputs ? 'Указать оклад' : 'Открыть расчёт'} ${icon('arrow-right')}</a>`);
}

function tick() {
  const previousDate = date;
  const now = Date.now();
  const currentDate = today(now);
  if (currentDate !== date) {
    const followedToday = selected === date;
    date = currentDate;
    if (followedToday && screen === 'overview') {
      selected = date;
      view = month(date);
    }
    updateOverview();
    if (screen === 'calendar') {
      $('calendar-content').querySelector('[aria-current="date"]')?.removeAttribute('aria-current');
      $('calendar-content').querySelector(`[data-day="${date}"]`)?.setAttribute('aria-current', 'date');
    }
  }
  if (!liveShift || currentDate !== previousDate || now < lastTickTime || (liveShift.target !== null && now >= liveShift.target)) {
    liveShift = shiftState(now, data);
  }
  lastTickTime = now;
  const state = liveShift;
  const [tag, title, tone] = heroLabels[state.status];
  const statusKey = `${state.status}/${state.shift}/${state.target}`;
  if (statusKey !== lastStatus) {
    if (lastStatus !== undefined && screen === 'overview' && previousDate === date) updateOverview();
    lastStatus = statusKey;
    $('shift-hero').dataset.tone = tone;
    setText('shift-state', tag);
    setText('shift-title', title);
    setText('shift-description', !Number.isFinite(state.target) ? 'Будущих смен нет в доступном календаре' : state.status === 'active'
      ? `${shortDate.format(state.shift)} · 20:00 → ${shortDate.format(state.shift + DAY)} · 08:00`
      : `Следующая смена · ${shortDate.format(state.shift)} в 20:00`);
    setText('shift-count-label', state.status === 'active' ? 'До конца смены' : 'До начала смены');
    setText('shift-progress-label', state.status === 'active' ? 'смены пройдено' : 'паузы прошло');
    if (screen === 'payroll') renderPayResult(false);
  }
  const seconds = Number.isFinite(state.target) ? Math.max(0, Math.ceil((state.target - now) / 1000)) : null;
  const time = seconds === null ? '—' : [Math.floor(seconds / 3600), Math.floor(seconds % 3600 / 60), seconds % 60]
    .map(value => String(value).padStart(2, '0')).join(':');
  const progress = Math.floor(shiftProgress(now, state.from, state.target) * 100);
  const countdown = $('shift-countdown');
  if (countdown.textContent !== time) {
    countdown.textContent = time;
    if (screen === 'overview' && !reducedMotion.matches) {
      countdown.animate([{ opacity: 0.78 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' });
    }
  }
  setText('shift-percent', `${progress}%`);
  const ring = $('shift-progress');
  if (ring.getAttribute('aria-valuenow') !== String(progress)) {
    ring.setAttribute('aria-valuenow', progress);
    ring.style.setProperty('--progress', `${progress}%`);
  }
}

function monthNav() {
  return `<div class="calendar-nav" aria-label="Навигация по месяцам">
    ${button('', `data-action="prev-month" aria-label="Предыдущий месяц" ${view <= month(MIN_DAY) ? 'disabled' : ''}`, 'icon-button secondary', 'chevron-left')}
    ${button(monthTitle(view), `data-action="pick-month" aria-label="${monthTitle(view)} · Выбрать месяц и год"`, 'secondary', 'calendar-days')}
    ${button('', `data-action="next-month" aria-label="Следующий месяц" ${view >= month(MAX_DAY) ? 'disabled' : ''}`, 'icon-button secondary', 'chevron-right')}
    ${button('Сегодня', 'data-action="today"', 'quiet')}
  </div>`;
}

const calendarLabel = { work: '20:00', extra: '+20:00', rest: 'Отдых', vacation: 'Отпуск', sick: 'Бол.', cancelled: 'Отмена' };

function calendarGrid() {
  const offset = (new Date(view).getUTCDay() + 6) % 7;
  const length = (moveMonth(view, 1) - view) / DAY;
  const days = Array.from({ length: Math.ceil((offset + length) / 7) * 7 }, (_, index) => {
    const day = view + (index - offset) * DAY;
    if (day < MIN_DAY || day > MAX_DAY) return '<span aria-hidden="true"></span>';
    const info = dayInfo(day, data);
    return `<button type="button" class="calendar-day${month(day) !== view ? ' outside' : ''}" data-day="${day}" data-tone="${info.status}"
      aria-pressed="${day === selected}" ${day === date ? 'aria-current="date"' : ''} aria-description="${shortDate.format(day)}, ${dayLabels[info.status]}"
      tabindex="${day === selected ? 0 : -1}"><span class="day-number">${new Date(day).getUTCDate()}</span><span class="day-label">${calendarLabel[info.status]}</span></button>`;
  }).join('');
  return `<div class="calendar-week" aria-hidden="true">${['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс'].map(day => `<span>${day}</span>`).join('')}</div>
    <div class="calendar-grid" role="group" aria-label="Дни месяца">${days}</div>
    <div class="legend">${Object.entries(dayLabels).filter(([key]) => key !== 'cancelled').map(([tone, title]) => `<span data-tone="${tone}"><i></i>${title}</span>`).join('')}</div>`;
}

function dayDetail() {
  const info = dayInfo(selected, data);
  const description = info.work ? `20:00 — 08:00 · завершение ${shortDate.format(selected + DAY)}` : 'Новая смена в этот день не начинается.';
  const choices = { '': 'По циклу 2/2', extra: 'Дополнительная смена', cancelled: 'Отмена смены', sick: 'Больничный' };
  const irrelevantChoice = info.planned ? 'extra' : 'cancelled';
  const options = Object.entries(choices)
    .filter(([value]) => value !== irrelevantChoice || value === info.override)
    .map(([value, label]) => `<option value="${value}" ${(info.override ?? '') === value ? 'selected' : ''}>${label}</option>`).join('');
  return `<div class="stack"><span class="pill" data-tone="${info.status}">${dayLabels[info.status]}</span>
    <p class="day-description">${description}</p>
    ${info.morning ? '<p class="muted">До 08:00 продолжается смена, начавшаяся накануне.</p>' : ''}
    ${info.holiday ? '<p class="muted">Федеральный нерабочий праздничный день.</p>' : ''}
    <label class="field" for="override">График на выбранный день<select id="override">${options}</select></label>
    ${info.override ? button('Сбросить изменение', 'data-action="reset-override"', 'quiet') : ''}
    ${button(info.status === 'vacation' || data.vacations.some(([from, to]) => from <= selected && selected <= to) ? 'Убрать день из отпуска' : 'Отметить день отпуском', 'data-action="toggle-day-leave"', 'secondary', 'calendar-days')}
  </div>`;
}

function vacationList() {
  if (!data.vacations.length) return '<p class="empty-state">Отпуск пока не запланирован.</p>';
  return `<div class="list vacation-list">${data.vacations.map((range, index) => {
    const result = vacationSummary(range, data);
    const estimate = rub(result.vacationPay);
    return `<div class="list-row vacation-row"><div class="list-copy"><strong class="list-title">${rangeTitle(range)}</strong>
      <span class="list-description">${digits(result.days)} календ. дн. · ${digits(result.paidDays)} оплач. дн. · ${digits(result.missed)} пропущ. смен</span>
      <span class="list-description">Отпускные за период · ${estimate} · снижение оклада · ${rub(result.salaryLoss)}</span></div>
      <div class="row-actions">
      ${button('', `data-action="edit-leave" data-index="${index}" aria-label="Редактировать отпуск"`, 'icon-button secondary', 'edit')}
      ${button('', `data-action="delete-leave" data-index="${index}" aria-label="Удалить отпуск"`, 'icon-button danger', 'trash')}
      </div></div>`;
  }).join('')}</div>`;
}

function renderCalendar() {
  $('calendar-content').innerHTML = pageHeader('Календарь', 'Смены, отпуск и изменения графика.', monthNav()) +
    `<div class="content-grid calendar-layout">${panel(monthTitle(view), calendarGrid(), '', 'data-calendar-panel')}
      ${panel(cap(fullDate.format(selected)), dayDetail(), 'Дата начала смены', 'id="day-details"')}</div>
      ${panel('Отпуск', `<div class="stack">${button('Добавить отпуск', 'data-action="add-leave"', 'primary', 'plus')}${vacationList()}
      <p class="muted">Отпуск снимает смены по датам их начала. Пересечения учитываются один раз, а федеральные праздники исключаются из оплачиваемых дней.</p></div>`, '', 'id="leave-panel"')}`;
}

function inputField(key, value) {
  const { label, unit, max = 100000000, step = 0.01, optional } = fields[key];
  return `<label class="field" for="${key}">${label}${unit ? `, ${unit}` : ''}<input type="number" id="${key}" data-pay="${key}" inputmode="decimal"
    min="0" max="${max}" step="${step}" value="${value ?? ''}" placeholder="${optional ? 'Не указано' : '0'}"></label>`;
}

function renderPayroll() {
  const settings = monthSettings(data, view);
  const field = key => inputField(key, key === 'salary' ? data.salary || '' : fields[key].global ? data[key] : settings[key]);
  const methods = { schedule: 'Индивидуальный график', production: 'Производственный календарь', manual: 'Ручная норма' };
  const detailsOpen = Boolean($('calculation-settings')?.open);
  $('payroll-content').innerHTML = pageHeader('Зарплата', 'Прогноз начислений по графику и твоим настройкам.', monthNav()) +
    `<div class="content-grid payroll-layout"><div class="stack">
      ${panel('Исходные данные', `<div class="field-grid">${field('salary')}${field('bonus')}</div><p class="muted">12 ч на смене · 10,5 оплач. ч · налог 13%</p>`)}
      ${panel('Настройки начислений', `<details id="calculation-settings" class="settings-details" ${detailsOpen ? 'open' : ''}><summary>Настройки расчёта</summary>
      <div class="stack settings-body"><label class="field" for="normMethod">Метод определения нормы часов<select id="normMethod">
      ${Object.entries(methods).map(([value, label]) => `<option value="${value}" ${data.normMethod === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      <div class="field-grid">${['manualHours', 'nightHours', 'nightRate', 'overtimeHours', 'overtimeRate', 'holidayPay', 'additions', 'deduct'].map(field).join('')}</div>
      <h3 class="subheading">Отпуск</h3><div class="field-grid">${['vacPay', 'average', 'vacDays'].map(field).join('')}</div>
      <p class="muted">Средний заработок берётся из твоих данных. Оценка для полных 12 месяцев использует делитель 29,3.</p>
      </div></details>`)}
      ${panel('Фактические поступления', `${field('received')}<p class="muted">Запиши общую сумму, поступившую на счёт в выбранном месяце. Прогноз начислений считается отдельно.</p>`)}
    </div><div class="stack" id="pay-result"></div></div>`;
  lastResult = null;
  renderPayResult(false);
}

function rows(items) {
  return `<dl class="breakdown">${items.map(([label, value]) => `<div class="breakdown-row"><dt>${label}</dt><dd>${value}</dd></div>`).join('')}</dl>`;
}

function renderPayResult(animate) {
  if (!$('pay-result') || screen !== 'payroll') return;
  const result = payroll(view, data);
  const source = monthSettings(data, view);
  const old = lastResult;
  lastResult = result.net;
  const parts = [
    ['Оклад', result.base, 'base'], ['Премия', result.premium, 'bonus'],
    ['Ночные', result.nightPay, 'night'], ['Отпускные', result.vacationPay, 'vacation'],
    ['Доплаты', result.overtimePay + result.holidayPay + result.extraShiftPay + result.additions, 'extra'],
  ];
  const chart = result.gross > 0 ? `
    <div class="composition" aria-hidden="true">${parts.filter(([, n]) => n > 0).map(([, n, color]) => `<span data-part="${color}" style="--share:${n / result.gross}"></span>`).join('')}</div>
    <ul class="chart-legend">${parts.filter(([, n]) => n > 0).map(([title, n, color]) => `<li><i data-part="${color}"></i><span>${title}</span><b>${rub(n)}</b></li>`).join('')}</ul>`
    : '<p class="empty-state">Диаграмма появится после ввода начислений.</p>';
  const payNotice = [
    result.missingVacationBasis ? 'Отпускные не вошли в итог. Укажи средний заработок или фактическую сумму.' : '',
    result.missingHoursBasis ? 'Выбранная норма часов недоступна. Введи норму вручную или выбери индивидуальный график для расчёта часовых начислений.' : '',
    'Личная модель. Премия учитывается в введённом размере. Доплаты за праздничные смены и переработку зависят от табеля и правил работодателя.',
  ].filter(Boolean);
  $('pay-result').innerHTML = panel(result.incomplete ? 'На руки · частичный прогноз' : 'На руки · прогноз', `<p id="pay-net" class="amount amount-large" data-net="${result.net}">${rub(result.net)}</p>
    <p class="muted">${monthTitle(view)} · по датам начала смен</p>${chart}`, '', 'id="salary-summary"') +
    panel('Разбивка', rows([
      ['Плановые смены', digits(result.planned)], ['Дополнительные смены', digits(result.extra)], ['Завершены по графику', digits(result.completed)],
      ['Оставшиеся смены', digits(result.remaining)], ['Фактически завершённые часы', hours(result.workedHours)], ['Оплачиваемые часы завершённых смен', hours(result.workedPaidHours)], ['Оплачиваемые часы · прогноз', hours(result.paidHours)],
      ['Оплачиваемые ночные часы · прогноз', hours(result.nightHours)], ['Часы на сменах в праздники', hours(result.holidayHours)], ['Норма часов', hours(result.normHours)],
      ['Расчётная часовая ставка', result.rate == null ? '—' : `${rub(result.rate)}/ч`], ['Оклад к начислению', rub(result.base)], ['Премия', rub(result.premium)], ['Ночная надбавка', rub(result.nightPay)],
      [source.vacPay == null ? 'Отпускные · оценка' : 'Отпускные · введено', result.missingVacationBasis ? '—' : rub(result.vacationPay)],
      ['Оплата дополнительных смен', rub(result.extraShiftPay)], ['Переработки', rub(result.overtimePay)], ['Праздничные', rub(result.holidayPay)],
      ['Прочие выплаты', rub(result.additions)], ['До налога', rub(result.gross)], ['Налог · 13%', rub(result.tax)],
      ['Прочие вычеты', rub(result.deduct)], ['Фактически поступило', result.received == null ? '—' : rub(result.received)],
    ]) + payNotice.map(line => `<p class="muted pay-note">${line}</p>`).join(''));
  cancelAnimationFrame(numberMotion);
  if (!animate || old === null || old === result.net || reducedMotion.matches) return;
  const output = $('pay-net');
  const start = performance.now();
  const paint = time => {
    const fraction = Math.min(1, (time - start) / 220);
    output.textContent = rub(old + (result.net - old) * (1 - (1 - fraction) ** 3));
    if (fraction < 1) numberMotion = requestAnimationFrame(paint);
  };
  numberMotion = requestAnimationFrame(paint);
}

function renderAnalytics() {
  const stats = yearStats(year, data, Date.now());
  const yearTotal = key => stats.reduce((sum, result) => sum + (result[key] ?? 0), 0);
  const completion = yearTotal('count') ? 100 * yearTotal('completed') / yearTotal('count') : 0;
  const [label, formatter] = metrics[chartMetric];
  const values = stats.map(value => value[chartMetric]);
  const peak = Math.max(1, ...values.map(Math.abs));
  const selectedMonth = Date.UTC(year, chartIndex, 1);
  const current = stats[chartIndex];
  const previous = payroll(moveMonth(selectedMonth, -1), data);
  const delta = values[chartIndex] == null || previous[chartMetric] == null ? null : values[chartIndex] - previous[chartMetric];
  const chart = `<div class="chart-controls"><label class="field" for="chartMetric">Показатель<select id="chartMetric">
    ${Object.entries(metrics).map(([key, [title]]) => `<option value="${key}" ${key === chartMetric ? 'selected' : ''}>${title}</option>`).join('')}</select></label></div>
    <div class="chart-bars" role="group" aria-label="${label} по месяцам">${values.map((value, index) => {
      const name = cap(monthOnly.format(Date.UTC(year, index, 1)).replace('.', ''));
      return `<button type="button" class="chart-bar" data-action="chart-month" data-index="${index}" aria-pressed="${index === chartIndex}" aria-label="${name}, ${formatter(value)}">
        <span class="bar-area"><span class="bar-fill ${value < 0 ? 'negative' : ''}" style="--height:${100 * Math.abs(value) / peak}%"></span></span><span class="bar-label">${name}</span></button>`;
    }).join('')}</div>
    ${rows([[monthTitle(selectedMonth), formatter(values[chartIndex])], ['К предыдущему месяцу', `${delta > 0 ? '+' : ''}${formatter(delta)}`], ['График месяца', `${current.completed} из ${current.count} смен завершены`]])}`;
  const next = moveMonth(date, 1);
  const future = payroll(next, data);
  const nav = `<div class="calendar-nav">
    ${button('', `data-action="year-prev" aria-label="Предыдущий год" ${year <= 1900 ? 'disabled' : ''}`, 'icon-button secondary', 'chevron-left')}
    ${button(String(year), `data-action="pick-year" aria-label="${year} · Выбрать год"`)}
    ${button('', `data-action="year-next" aria-label="Следующий год" ${year >= 2200 ? 'disabled' : ''}`, 'icon-button secondary', 'chevron-right')}
    </div>`;
  $('analytics-content').innerHTML = pageHeader('Аналитика', 'Сравнение графика и начислений по месяцам.', nav) +
    `<div class="metric-grid analytics-metrics">${[
      metric('Смены за год', digits(yearTotal('count')), `Завершено ${digits(yearTotal('completed'))}`, 'calendar'),
      metric('Выходные', digits(yearTotal('off')), `Отпуск · ${digits(yearTotal('vac'))} дн.`, 'sun', 'rest'),
      metric('Выполнение графика', `${digits(completion)}%`, 'Доля завершённых смен', 'check'),
      metric('Ночные надбавки', rub(yearTotal('nightPay')), 'Оценка за год до налога', 'moon'),
    ].join('')}</div>` +
    panel('Динамика по месяцам', chart, chartMetric === 'received' ? 'Поступления показаны по месяцу получения.' : 'При неполных данных прогноз учитывает доступные начисления.') +
    panel('Следующий месяц', rows([['Расчётный месяц', monthTitle(next)], [future.incomplete ? 'Частичный прогноз на руки' : 'Прогноз на руки', data.salary || future.gross ? rub(future.net) : '—'],
      ['Смены', digits(future.count)], ['Оплачиваемые часы', hours(future.paidHours)]]));
}

function renderSettings() {
  $('settings-content').innerHTML = pageHeader('Настройки', 'Внешний вид и резервные копии.') +
    `<div class="content-grid">
      ${panel('Интерфейс', `<label class="field">Размер ячеек календаря<select id="density">
      <option value="comfortable" ${data.preferences.density !== 'compact' ? 'selected' : ''}>Обычный</option><option value="compact" ${data.preferences.density === 'compact' ? 'selected' : ''}>Компактный</option>
      </select></label>`)}
      ${panel('Резервная копия', `<div class="stack"><p class="muted">Файл JSON содержит график, отпуск и финансовые настройки. Данные хранятся в этом браузере.</p>
      <div class="form-actions">${button('Экспортировать', 'data-action="export"', 'secondary', 'download')}
      ${button('Импортировать', 'data-action="import"', 'secondary', 'upload')}</div>
      <input id="backup-file" type="file" accept=".json,application/json" hidden></div>`)}
    </div>${panel('Как считается график', rows([['Ритм', '2 рабочих / 2 выходных'], ['Начало отсчёта', '27 ноября 2026'], ['Время смены', '20:00–08:00 МСК'], ['Часовой пояс', 'Москва · UTC+3'], ['Производственный календарь', '40-часовая неделя · 2026–2027']]) +
      `<p class="muted">Смены относятся к месяцу начала. Правки одного дня сохраняют фазу цикла.</p>`)}`;
}

function renderScreen() {
  if (screen === 'overview') updateOverview();
  if (screen === 'calendar') renderCalendar();
  if (screen === 'payroll') renderPayroll();
  if (screen === 'analytics') renderAnalytics();
  if (screen === 'settings') renderSettings();
  tick();
}

function navigate(focus = false) {
  if (focus) {
    clearTimeout(noticeTimer);
    cancelAnimationFrame(noticeFrame);
    setText('notice', '');
  }
  const requested = location.hash.slice(1);
  screen = screens.includes(requested) ? requested : 'overview';
  for (const name of screens) $(name).hidden = name !== screen;
  document.querySelectorAll('[data-nav]').forEach(link => {
    if (link.dataset.nav === screen) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  });
  renderScreen();
  if (focus) {
    window.scrollTo(0, 0);
    const heading = $(screen).querySelector('h1');
    heading?.focus({ preventScroll: true });
  }
}

function refreshCalendarFocus(selector) {
  renderCalendar();
  const control = $('calendar-content').querySelector(selector);
  control?.focus({ preventScroll: true });
}

function changeMonth(target, trigger) {
  if (target < month(MIN_DAY) || target > month(MAX_DAY)) return;
  view = target;
  selected = target === month(date) ? date : target;
  renderScreen();
  document.querySelector(`#${screen} [data-action="${trigger}"]:not(:disabled)`)?.focus({ preventScroll: true });
}

function selectDate(day) {
  if (day < MIN_DAY || day > MAX_DAY) return;
  const changedMonth = month(day) !== view;
  selected = day;
  view = month(day);
  if (changedMonth) {
    refreshCalendarFocus(`[data-day="${day}"]`);
  } else {
    for (const button of $('calendar-content').querySelectorAll('[data-day]')) {
      const isSelected = Number(button.dataset.day) === day;
      button.setAttribute('aria-pressed', String(isSelected));
      button.tabIndex = isSelected ? 0 : -1;
      if (isSelected) button.focus({ preventScroll: true });
    }
    $('day-details').querySelector('.panel-title').textContent = cap(fullDate.format(selected));
    $('day-details').querySelector('.panel-body').innerHTML = dayDetail();
  }
}

function openDialog(title, content, submit, onSubmit, danger = false) {
  const dialog = $('editor');
  focusBeforeDialog = document.activeElement;
  dialog.innerHTML = `<form class="dialog-form"><div class="dialog-header"><h2 id="editor-title">${title}</h2>
    ${button('', 'data-action="close-dialog" aria-label="Закрыть"', 'icon-button quiet', 'close')}</div>
    ${content}<p class="form-error" id="dialog-error" role="alert"></p>
    <div class="dialog-actions">${button('Отмена', 'data-action="close-dialog"', 'secondary')}
    <button type="submit" class="button ${danger ? 'danger' : 'primary'}">${submit}</button></div></form>`;
  dialogAction = onSubmit;
  dialog.showModal();
}

function leaveDialog(index) {
  const editing = index !== undefined;
  const [from, to] = editing ? data.vacations[index] : [selected, selected];
  openDialog(editing ? 'Редактировать отпуск' : 'Добавить отпуск', `<div class="field-grid">
    <label class="field">Начало<input id="vacFrom" type="date" required min="${iso(MIN_DAY)}" max="${iso(MAX_DAY)}" value="${iso(from)}"></label>
    <label class="field">Конец включительно<input id="vacTo" type="date" required min="${iso(MIN_DAY)}" max="${iso(MAX_DAY)}" value="${iso(to)}"></label></div>`,
  'Сохранить', () => {
    const start = parseDate($('vacFrom').value);
    const end = parseDate($('vacTo').value);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return 'Проверь даты. Конец отпуска должен быть не раньше начала.';
    if (editing) data.vacations.splice(index, 1, [start, end]);
    else data.vacations.push([start, end]);
    selected = start;
    view = month(start);
    commitChange(editing ? 'Период изменён.' : 'Отпуск добавлен.');
    animateLeaveList();
  });
}

function removeLeave(index) {
  openDialog('Удалить отпуск?', `<p class="muted">${rangeTitle(data.vacations[index])}. Смены, которые не перекрыты другими отметками, вернутся в график.</p>`, 'Удалить', () => {
    data.vacations.splice(index, 1);
    commitChange('Период удалён.');
    animateLeaveList();
  }, true);
}

function pickMonth() {
  const date = new Date(view);
  openDialog('Выбрать месяц и год', `<div class="field-grid"><label class="field">Месяц<select id="jumpMonth">
    ${Array.from({ length: 12 }, (_, index) => `<option value="${index}" ${index === date.getUTCMonth() ? 'selected' : ''}>${cap(dateText({ month: 'long' }).format(Date.UTC(2026, index, 1)))}</option>`).join('')}
    </select></label><label class="field">Год<input id="jumpYear" inputmode="numeric" type="number" min="1900" max="2200" step="1" required value="${date.getUTCFullYear()}"></label></div>`,
  'Открыть месяц', () => changeMonth(Date.UTC(Number($('jumpYear').value), Number($('jumpMonth').value), 1), 'pick-month'));
}

function pickYear() {
  openDialog('Выбрать год', `<label class="field">Год<input id="jumpYear" inputmode="numeric" type="number" min="1900" max="2200" step="1" required value="${year}"></label>`, 'Открыть год', () => {
    year = Number($('jumpYear').value);
    renderAnalytics();
  });
}

function commitChange(message, focus) {
  save();
  liveShift = null;
  updateOverview();
  renderScreen();
  if (focus) document.querySelector(focus)?.focus({ preventScroll: true });
  notify(message);
}

function animateLeaveList() {
  if (reducedMotion.matches) return;
  $('leave-panel')?.querySelector('.vacation-list, .empty-state')?.animate(
    [{ opacity: 0.45, transform: 'translateY(3px)' }, { opacity: 1, transform: 'translateY(0)' }],
    { duration: 200, easing: 'ease-out' },
  );
}

function applyOverride(value) {
  const key = iso(selected);
  if (value) data.overrides[key] = value;
  else delete data.overrides[key];
  commitChange(value ? 'График дня обновлён.' : 'Восстановлен цикл 2/2.', '#override');
}

function toggleDayLeave() {
  const existing = data.vacations.some(([from, to]) => from <= selected && selected <= to);
  if (existing) data.vacations = removeVacationDay(data.vacations, selected);
  else data.vacations.push([selected, selected]);
  commitChange(existing ? 'День убран из отпуска.' : 'День отмечен отпуском.', '[data-action="toggle-day-leave"]');
  animateLeaveList();
}

function exportBackup() {
  const link = document.createElement('a');
  let backup;
  try {
    backup = exportData(data);
  } catch (error) {
    notify(error.message);
    return;
  }
  const url = URL.createObjectURL(new Blob([backup], { type: 'application/json' }));
  link.href = url;
  link.download = `nightshift-${iso(date)}.json`;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30000);
  notify('Резервная копия подготовлена.');
}

async function readBackup(file) {
  if (!file) return;
  let backup;
  try {
    if (file.size > BACKUP_LIMIT) throw new Error('Размер файла превышает 5 МБ.');
    backup = importData(await file.text());
  } catch (error) {
    notify(`Импорт не выполнен. ${error.message}`);
    return;
  }
  openDialog('Восстановить резервную копию?', '<p class="muted">Содержимое резервной копии заменит данные этого браузера.</p>', 'Восстановить', () => {
    try {
      saveData(backup);
    } catch {
      return 'Браузер не смог сохранить резервную копию.';
    }
    data = backup;
    document.documentElement.dataset.density = data.preferences.density ?? 'comfortable';
    commitChange('Резервная копия восстановлена.');
  });
}

function mutatePay(input) {
  const key = input.dataset.pay;
  const field = fields[key];
  if (!input.validity.valid) {
    input.setAttribute('aria-invalid', 'true');
    return;
  }
  input.removeAttribute('aria-invalid');
  const value = input.value === '' ? (field.optional ? null : 0) : input.valueAsNumber;
  if (key === 'salary' || field.global) data[key] = value;
  else data.months[monthKey(view)] = { ...monthSettings(data, view), [key]: value };
  save();
  renderPayResult(true);
}

const actions = {
  'current-payroll': () => { selected = date; view = month(date); },
  'prev-month': () => changeMonth(moveMonth(view, -1), 'prev-month'),
  'next-month': () => changeMonth(moveMonth(view, 1), 'next-month'),
  'pick-month': pickMonth, today: () => changeMonth(month(date), 'today'),
  'add-leave': () => leaveDialog(), 'edit-leave': element => leaveDialog(Number(element.dataset.index)),
  'delete-leave': element => removeLeave(Number(element.dataset.index)),
  'toggle-day-leave': toggleDayLeave, 'reset-override': () => applyOverride(''),
  'close-dialog': () => $('editor').close(),
  'year-prev': () => { year -= 1; renderAnalytics(); $('analytics-content').querySelector('[data-action="year-prev"]:not(:disabled)')?.focus(); },
  'year-next': () => { year += 1; renderAnalytics(); $('analytics-content').querySelector('[data-action="year-next"]:not(:disabled)')?.focus(); },
  'pick-year': pickYear,
  'chart-month': element => {
    chartIndex = Number(element.dataset.index);
    renderAnalytics();
    $('analytics-content').querySelector(`[data-index="${chartIndex}"]`)?.focus({ preventScroll: true });
  },
  export: exportBackup, import: () => $('backup-file').click(),
};

document.querySelector('.skip-link').addEventListener('click', event => {
  event.preventDefault();
  $('main').focus();
});

document.addEventListener('click', event => {
  const item = event.target.closest('[data-action], [data-day]');
  if (!item) return;
  if (item.hasAttribute('data-day')) selectDate(Number(item.dataset.day));
  else actions[item.dataset.action]?.(item);
});

document.addEventListener('keydown', event => {
  const control = event.target.closest('[data-day]');
  const offset = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 }[event.key];
  if (!control || !offset) return;
  event.preventDefault();
  selectDate(Number(control.dataset.day) + offset * DAY);
});

document.addEventListener('input', event => {
  if (event.target.matches('[data-pay]')) mutatePay(event.target);
});

document.addEventListener('change', event => {
  const { id, value } = event.target;
  if (id === 'override') applyOverride(value);
  if (id === 'normMethod') {
    data.normMethod = value;
    save();
    renderPayResult(true);
  }
  if (id === 'vacFrom' && $('vacTo').value < value) $('vacTo').value = value;
  if (id === 'chartMetric') {
    chartMetric = value;
    renderAnalytics();
    $('chartMetric').focus({ preventScroll: true });
  }
  if (id === 'density') {
    document.documentElement.dataset.density = value;
    data.preferences.density = value;
    save();
  }
  if (id === 'backup-file') {
    readBackup(event.target.files[0]);
    event.target.value = '';
  }
});

$('editor').addEventListener('submit', event => {
  event.preventDefault();
  const error = dialogAction?.();
  if (error) setText('dialog-error', error);
  else $('editor').close();
});

$('editor').addEventListener('close', () => {
  if (focusBeforeDialog?.isConnected) focusBeforeDialog.focus({ preventScroll: true });
  else {
    const target = document.querySelector(`#${screen} [data-action="add-leave"], #${screen} [data-action="pick-month"], #${screen} [data-action="pick-year"], #${screen} [data-action="import"]`);
    target?.focus({ preventScroll: true });
  }
  dialogAction = null;
  focusBeforeDialog = null;
});

window.addEventListener('hashchange', () => navigate(true));
document.addEventListener('visibilitychange', () => {
  clearInterval(timer);
  if (!document.hidden) {
    tick();
    timer = setInterval(tick, 1000);
  }
});

document.documentElement.dataset.density = data.preferences.density ?? 'comfortable';
updateOverview();
storageWarning();
navigate();
if (!document.hidden) timer = setInterval(tick, 1000);
