import assert from 'node:assert/strict';
import { mkdir, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { test } from 'node:test';

const require = createRequire(import.meta.url);
const playwright = require(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const url = new URL(process.env.NIGHTSHIFT_URL || 'http://127.0.0.1:3000/');
const screenshots = resolve(process.env.NIGHTSHIFT_SCREENSHOTS || 'artifacts/screenshots');
const browsers = (process.env.NIGHTSHIFT_BROWSERS || 'chromium').split(',');
const requestedWidths = process.env.NIGHTSHIFT_WIDTHS?.split(',').map(Number);
const viewports = [
  [320, 568], [375, 812], [390, 844], [402, 874], [430, 932],
  [768, 1024], [1280, 800], [1440, 900], [1920, 1080],
].filter(([width]) => !requestedWidths || requestedWidths.includes(width));
const workTime = '2026-11-27T19:15:00+03:00';
const activeTime = '2026-11-28T02:00:00+03:00';
const restTime = '2026-11-29T12:00:00+03:00';
const names = {
  overview: 'Обзор', calendar: 'Календарь', payroll: 'Зарплата',
  analytics: 'Аналитика', settings: 'Настройки',
};

function button(page, name) {
  return page.getByRole('button', { name, exact: typeof name === 'string' });
}

async function navigate(page, screen) {
  await page.getByRole('navigation', { name: 'Разделы' })
    .getByRole('link', { name: names[screen], exact: true }).click();
  await page.locator(`#${screen}`).waitFor({ state: 'visible' });
}

async function open(page, screen = 'overview') {
  const response = await page.goto(screen === 'overview' ? url.href : new URL(`#${screen}`, url).href);
  assert.equal(response?.status(), 200);
  await page.locator(`#${screen}`).waitFor({ state: 'visible' });
}

async function contains(locator, pattern) {
  await locator.filter({ hasText: pattern }).waitFor({ state: 'visible' });
}

async function freeze(page, value) {
  await page.clock.setFixedTime(new Date(value));
}

function day(page, dayNumber) {
  return dateButton(page, 2026, 11, dayNumber);
}

function dateButton(page, year, month, dayNumber) {
  return page.locator(`[data-day="${Date.UTC(year, month - 1, dayNumber)}"]`);
}

async function dayStatus(control) {
  return (await control.getAttribute('aria-description')) || (await control.getAttribute('aria-label'));
}

async function fillPayroll(page) {
  await page.locator('#salary').fill('105000');
  await page.locator('#bonus').fill('6000');
  await page.locator('#bonus').press('Tab');
}

async function addVacation(page, from, to, snapshot) {
  await button(page, 'Добавить отпуск').first().click();
  const dialog = page.getByRole('dialog');
  await dialog.waitFor();
  await dialog.locator('#vacFrom').fill(from);
  await dialog.locator('#vacTo').fill(to);
  await snapshot?.(dialog);
  await button(dialog, 'Сохранить').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function visualSetup(page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    await Promise.allSettled(document.getAnimations()
      .filter(animation => animation.effect?.getComputedTiming().endTime < Infinity)
      .map(animation => animation.finished));
  });
}

async function assertLayout(page, width) {
  const dimensions = await page.evaluate(() => {
    const scrolling = document.scrollingElement;
    return [scrolling.scrollWidth, scrolling.clientWidth, window.innerWidth];
  });
  assert.equal(dimensions[2], width, 'a mobile viewport keeps its CSS width');
  assert.ok(dimensions[0] <= dimensions[1] + 1, `no horizontal document overflow: ${dimensions}`);
}

async function capture(page, browser, state, width, height, { fullPage = false, section } = {}) {
  if (process.env.NIGHTSHIFT_SKIP_SCREENSHOTS === '1') return;
  await visualSetup(page);
  const basename = `after-${browser}-${state}-${width}x${height}`;
  if (section) {
    await section.screenshot({ path: resolve(screenshots, `${basename}-detail.png`), animations: 'disabled', scale: 'css' });
  }
  if (!state.startsWith('vacation-')) await page.evaluate(() => scrollTo(0, 0));
  if (state === 'payroll-options') await page.locator('#calculation-settings').scrollIntoViewIfNeeded();
  if (state === 'analytics' && width < 760) await page.locator('.chart-bars').scrollIntoViewIfNeeded();
  const options = { animations: 'disabled', scale: 'css' };
  await page.screenshot({ ...options, path: resolve(screenshots, `${basename}.png`) });
  if (fullPage) await page.screenshot({ ...options, fullPage, path: resolve(screenshots, `${basename}-full.png`) });
}

async function configure(browser, width = 390, height = 844, options = {}) {
  const mobile = width <= 430;
  const context = await browser.newContext({
    viewport: { width, height },
    isMobile: mobile,
    hasTouch: mobile,
    timezoneId: 'America/Los_Angeles',
    locale: 'ru-RU',
    serviceWorkers: 'block',
    ...options,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8_000);
  const errors = [];
  page.on('pageerror', error => errors.push(`JavaScript: ${error.message}`));
  page.on('console', message => {
    if (message.type() === 'error') errors.push(`Console: ${message.text()}`);
  });
  page.on('requestfailed', request => errors.push(`Network: ${request.url()} ${request.failure()?.errorText}`));
  page.on('request', request => {
    const address = new URL(request.url());
    if (['http:', 'https:'].includes(address.protocol) && address.origin !== url.origin) {
      errors.push(`External request: ${address.href}`);
    }
  });
  page.on('response', response => {
    if (response.status() >= 400) errors.push(`HTTP ${response.status()}: ${response.url()}`);
  });
  function assertNoErrors() {
    assert.deepEqual(errors, []);
  }
  return { context, page, assertNoErrors };
}

for (const engine of browsers) {
  assert.ok(['chromium', 'webkit'].includes(engine), `Unsupported browser: ${engine}`);
  test(`Nightshift in ${engine}`, { concurrency: 3 }, async t => {
    const executablePath = engine === 'chromium' ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE : undefined;
    const browser = await playwright[engine].launch({ executablePath });
    t.after(() => browser.close());
    await mkdir(screenshots, { recursive: true });

    await t.test('Moscow countdown at 20:00, after midnight, and at 08:00', async t => {
      const { context, page, assertNoErrors } = await configure(browser);
      t.after(() => context.close());
      await freeze(page, '2026-11-27T19:59:59+03:00');
      await open(page);
      await contains(page.locator('#shift-title'), /Сегодня на работу/i);
      await contains(page.locator('#shift-countdown'), /00:00:01/);
      await freeze(page, '2026-11-27T20:00:00+03:00');
      await contains(page.locator('#shift-title'), /смена идёт|идёт рабочая смена|на смене/i);
      await contains(page.locator('#shift-countdown'), /12:00:00/);
      await freeze(page, activeTime);
      await contains(page.locator('#shift-countdown'), /06:00:00/);
      await contains(page.locator('#shift-percent'), /50%/);
      await freeze(page, '2026-11-28T08:00:00+03:00');
      await contains(page.locator('#shift-title'), /Сегодня на работу/i);
      await contains(page.locator('#shift-countdown'), /12:00:00/);
      await freeze(page, restTime);
      await contains(page.locator('#shift-title'), /выходной|отдыхаешь/i);
      assertNoErrors();
    });

    await t.test('Month navigation, cycle overrides, and cross-month vacation through reload', async t => {
      const { context, page, assertNoErrors } = await configure(browser);
      t.after(() => context.close());
      await freeze(page, workTime);
      await open(page, 'calendar');
      await day(page, 27).click();
      await contains(page.locator('#calendar-content'), /20:00.*08:00/s);
      const override = page.locator('#override');
      await override.selectOption('cancelled');
      assert.match(await dayStatus(day(page, 27)), /отмен|выходной/i);
      await override.selectOption('');
      await day(page, 29).click();
      await override.selectOption('extra');
      assert.match(await dayStatus(day(page, 29)), /доп\.?\s|смена/i);
      await day(page, 28).click();
      await override.selectOption('sick');
      assert.match(await dayStatus(day(page, 28)), /больничный/i);
      await override.selectOption('');

      await addVacation(page, '2026-11-27', '2026-12-02');
      assert.match(await dayStatus(day(page, 27)), /отпуск/i);
      await navigate(page, 'overview');
      await contains(page.locator('#shift-title'), /отпуск/i);
      await navigate(page, 'calendar');
      await button(page, 'Следующий месяц').click();
      assert.match(await dayStatus(dateButton(page, 2026, 12, 2)), /отпуск/i);
      await button(page, 'Следующий месяц').click();
      await contains(page.locator('#calendar-content'), /январь 2027/i);
      await button(page, /Выбрать месяц и год/i).click();
      await page.locator('#jumpMonth').selectOption('1');
      await page.locator('#jumpYear').fill('2028');
      await button(page.getByRole('dialog'), 'Открыть месяц').click();
      await dateButton(page, 2028, 2, 29).click();
      await contains(page.locator('#day-details'), /29 февраля/i);
      await button(page, 'Сегодня').click();
      await contains(page.locator('#calendar-content'), /ноябрь 2026/i);
      await page.reload();
      assert.match(await dayStatus(day(page, 27)), /отпуск/i);
      await button(page, 'Редактировать отпуск').first().click();
      await page.locator('#vacTo').fill('2026-11-27');
      await button(page.getByRole('dialog'), 'Сохранить').click();
      assert.doesNotMatch(await dayStatus(day(page, 28)), /отпуск/i);
      await button(page, 'Удалить отпуск').first().click();
      await button(page.getByRole('dialog'), 'Удалить').click();
      assert.doesNotMatch(await dayStatus(day(page, 27)), /отпуск/i);
      assert.match(await dayStatus(day(page, 29)), /доп\.?\s|смена/i);
      assertNoErrors();
    });

    await t.test('Payroll, legacy migration, financial backup validation and restoration', async t => {
      const { context, page, assertNoErrors } = await configure(browser, 390, 844, { acceptDownloads: true });
      t.after(() => context.close());
      await freeze(page, '2026-12-17T19:15:00+03:00');
      await page.addInitScript(() => {
        if (sessionStorage.getItem('seeded')) return;
        sessionStorage.setItem('seeded', '1');
        localStorage.setItem('nightshift.salary.v1', JSON.stringify({ salary: 105000, nightHours: 6 }));
        localStorage.setItem('nightshift.salarymonths.v1', JSON.stringify({ '2026-12': { bonus: 6000 } }));
        localStorage.setItem('nightshift.vacation.v1', JSON.stringify([[Date.UTC(2027, 0, 21), Date.UTC(2027, 0, 21)]]));
      });
      await open(page, 'payroll');
      assert.equal(await page.locator('#salary').inputValue(), '105000');
      assert.equal(await page.locator('#bonus').inputValue(), '6000');
      await contains(page.locator('#payroll-content'), /107[\u00a0\u202f ]010\s*₽/);
      await page.locator('#salary').fill('210000');
      await page.locator('#salary').press('Tab');
      await page.reload();
      assert.equal(await page.locator('#salary').inputValue(), '210000');
      await contains(page.locator('#payroll-content'), /208[\u00a0\u202f ]800\s*₽/);
      await navigate(page, 'settings');
      const exported = page.waitForEvent('download');
      await button(page, /Экспорт|Скачать копию/i).click();
      const download = await exported;
      const file = await readFile(await download.path());
      assert.match(file.toString(), /210000/);

      await navigate(page, 'payroll');
      await page.locator('#salary').fill('1');
      await page.locator('#salary').press('Tab');
      await page.getByRole('heading', { level: 1, name: 'Зарплата' }).tap();
      await navigate(page, 'settings');
      const input = page.locator('#settings-content input[type=file]');
      await input.setInputFiles({ name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{') });
      await contains(page.locator('#notice'), /Импорт не выполнен/i);
      await input.setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: file });
      const restore = page.getByRole('dialog');
      await button(restore, /Восстановить|Импортировать/i).click();
      await restore.waitFor({ state: 'hidden' });
      await navigate(page, 'payroll');
      assert.equal(await page.locator('#salary').inputValue(), '210000');
      await navigate(page, 'calendar');
      await button(page, 'Следующий месяц').click();
      assert.match(await dayStatus(dateButton(page, 2027, 1, 21)), /отпуск/i);
      assertNoErrors();
    });

    await t.test('Touch viewport, visible keyboard focus, and reduced motion', async t => {
      const { context, page, assertNoErrors } = await configure(browser, 390, 844, { reducedMotion: 'reduce' });
      t.after(() => context.close());
      await freeze(page, workTime);
      await open(page);
      assert.equal(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches), true);
      assert.equal(await page.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
      await page.keyboard.press('Tab');
      assert.equal(await page.evaluate(() => document.activeElement?.textContent?.trim()), 'Перейти к содержимому');
      assert.notEqual(await page.evaluate(() => getComputedStyle(document.activeElement).outlineStyle), 'none');
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');
      await navigate(page, 'payroll');
      await page.getByRole('link', { name: 'Перейти к содержимому' }).focus();
      await page.keyboard.press('Enter');
      assert.equal(await page.evaluate(() => document.activeElement?.id), 'main');
      assert.equal(new URL(page.url()).hash, '#payroll');
      const size = await page.locator('#salary').evaluate(element => parseFloat(getComputedStyle(element).fontSize));
      assert.ok(size >= 16, 'iOS numeric inputs use at least 16px');
      await assertLayout(page, 390);
      assertNoErrors();
    });

    await t.test('Annual chart comparison, density settings, and independent receipts', async t => {
      const { context, page, assertNoErrors } = await configure(browser, 1440, 900);
      t.after(() => context.close());
      await freeze(page, '2026-12-17T19:15:00+03:00');
      await open(page, 'payroll');
      await fillPayroll(page);
      await contains(page.locator('#pay-net'), /107[\u00a0\u202f ]010\s*₽/);
      const receipts = page.locator('#received');
      await receipts.fill('48250');
      await page.reload();
      assert.equal(await receipts.inputValue(), '48250');
      assert.equal(await page.locator('#pay-net').getAttribute('data-net'), '107010');
      await navigate(page, 'analytics');
      await page.locator('#chartMetric').selectOption('paidHours');
      const chart = page.getByRole('group', { name: /оплачиваемые часы по месяцам/i });
      assert.equal(await chart.getByRole('button').count(), 12);
      await chart.getByRole('button', { name: /^Ноя/i }).click();
      assert.equal(await chart.getByRole('button', { name: /^Ноя/i }).getAttribute('aria-pressed'), 'true');
      await button(page, 'Следующий год').click();
      await contains(page.locator('#analytics-content'), /ноябрь 2027/i);
      await navigate(page, 'settings');
      await page.locator('#density').selectOption('compact');
      await page.reload();
      assert.equal(await page.locator('#density').inputValue(), 'compact');
      assert.equal(await page.locator('html').getAttribute('data-density'), 'compact');
      assertNoErrors();
    });

    await Promise.all(viewports.map(([width, height]) => (
      t.test(`Responsive visuals at ${width} × ${height}`, async t => {
        const { context, page, assertNoErrors } = await configure(browser, width, height);
        t.after(() => context.close());
        const detailed = width === 390 || width === 1440;
        async function shot(state, section, fullPage = false) {
          await assertLayout(page, width);
          await capture(page, engine, state, width, height, {
            fullPage,
            section: detailed && section ? page.locator(section) : undefined,
          });
        }

        await freeze(page, workTime);
        await open(page);
        await contains(page.locator('#shift-title'), /Сегодня на работу/i);
        await shot('overview', '#shift-hero', detailed);
        await freeze(page, activeTime);
        await contains(page.locator('#shift-countdown'), /06:00:00/);
        await shot('active-night', '#shift-hero');
        await freeze(page, restTime);
        await contains(page.locator('#shift-title'), /выходной|отдыхаешь/i);
        await shot('rest', '#shift-hero');
        await navigate(page, 'calendar');
        await day(page, 27).click();
        await shot('calendar-work', '#day-details', detailed);
        await day(page, 29).click();
        await shot('calendar-rest');
        await addVacation(page, '2026-11-29', '2026-12-03', () => shot('vacation-add', 'dialog[open]'));
        await navigate(page, 'overview');
        await contains(page.locator('#shift-title'), /отпуск/i);
        await shot('vacation', '#shift-hero');
        await navigate(page, 'calendar');
        await button(page, 'Удалить отпуск').first().click();
        const dialog = page.getByRole('dialog');
        await dialog.waitFor();
        await shot('vacation-delete', 'dialog[open]');
        await button(dialog, 'Удалить').click();
        await dialog.waitFor({ state: 'hidden' });

        await navigate(page, 'payroll');
        await page.reload();
        await shot('payroll-empty', undefined, detailed);
        await fillPayroll(page);
        await contains(page.locator('#pay-net'), /107[\u00a0\u202f ]010\s*₽/);
        await shot('payroll-filled', '#salary-summary', detailed);
        await page.getByText('Настройки расчёта', { exact: true }).click();
        await shot('payroll-options', 'details[open]', detailed);
        await navigate(page, 'analytics');
        await shot('analytics', '.chart-bars', detailed);
        await navigate(page, 'settings');
        await shot('settings', undefined, detailed);
        assertNoErrors();
      })
    )));
  });
}
