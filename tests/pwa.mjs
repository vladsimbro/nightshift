import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';

const playwright = await import(process.env.PLAYWRIGHT_PACKAGE || 'playwright');
const scope = '/nightshift/';
const contentTypes = {
  css: 'text/css',
  html: 'text/html',
  js: 'text/javascript',
  mjs: 'text/javascript',
  png: 'image/png',
  svg: 'image/svg+xml',
  webmanifest: 'application/manifest+json',
};
const files = new Set([
  'index.html', 'styles.css', 'app.mjs', 'domain.mjs', 'dates.mjs', 'schedule.mjs',
  'payroll.mjs', 'storage.mjs',
  'register-sw.mjs', 'sw.js', 'site.webmanifest', 'icons/icon.svg',
  'icons/icon-192.png', 'icons/icon-512.png', 'icons/apple-touch-icon.png',
]);

async function serveProject(release) {
  const server = createServer(async (request, response) => {
    const pathname = new URL(request.url, 'http://localhost').pathname;
    const path = pathname.slice(scope.length) || 'index.html';
    if (!pathname.startsWith(scope) || !files.has(path)) {
      response.writeHead(404).end();
      return;
    }

    try {
      let content = await readFile(new URL(`../${path}`, import.meta.url));
      if (path === 'index.html') {
        content = `<!-- release ${release.html} -->\n${content}`;
      }
      if (path === 'sw.js') content = `${content}\n// Worker test revision: ${release.worker}\n`;
      const extension = path.split('.').at(-1);
      response.writeHead(200, {
        'Content-Type': contentTypes[extension],
        'Cache-Control': 'public, max-age=600',
      }).end(content);
    } catch {
      response.writeHead(500).end();
    }
  });

  const start = (port = 0) => new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const stop = () => new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections();
  });
  await start();
  const port = server.address().port;
  return { restart: () => start(port), stop, origin: `http://127.0.0.1:${port}` };
}

async function expectRelease(page, expected, url) {
  const response = url ? await page.goto(url) : await page.reload();
  assert.equal(response.status(), 200);
  assert.ok((await response.text()).startsWith(`<!-- release ${expected} -->`));
  await page.waitForFunction(() => /\d/.test(document.querySelector('#shift-countdown')?.textContent ?? ''));
}

const browserNames = (process.env.NIGHTSHIFT_BROWSERS || 'chromium').split(',');
for (const browserName of browserNames) {
  test(`${browserName}: installable scope, app refresh, worker update and offline return`, {
    timeout: 45_000,
  }, async (t) => {
    const release = { html: 1, worker: 1 };
    const { restart, stop, origin } = await serveProject(release);
    t.after(stop);

    const executablePath = browserName === 'chromium'
      ? process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      : undefined;
    const browser = await playwright[browserName].launch({ executablePath });
    t.after(() => browser.close());
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));

    const appUrl = origin + scope;
    await page.goto(appUrl);
    await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller));
    assert.equal(await page.evaluate(() => navigator.serviceWorker.controller.scriptURL), appUrl + 'sw.js');

    const manifestResponse = await context.request.get(appUrl + 'site.webmanifest');
    const manifest = await manifestResponse.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(new URL(manifest.start_url, manifestResponse.url()).href, appUrl);
    assert.equal(new URL(manifest.scope, manifestResponse.url()).href, appUrl);
    for (const icon of manifest.icons) {
      const iconResponse = await context.request.get(new URL(icon.src, manifestResponse.url()).href);
      assert.equal(iconResponse.status(), 200);
      assert.equal(iconResponse.headers()['content-type'], 'image/png');
    }

    // WebKit's simulated offline mode also blocks service-worker responses.
    // Stopping the real server and using a fresh URL tests the cached fallback.
    await stop();
    await expectRelease(page, 1, appUrl + '?offline=1');
    await restart();

    release.html = 2;
    await expectRelease(page, 2);
    await page.evaluate(() => {
      window.pendingInputMarker = 'typed text';
      window.workerChanged = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        window.workerChanged = true;
      }, { once: true });
    });

    release.worker = 2;
    await page.evaluate(async () => {
      const registration = await navigator.serviceWorker.ready;
      await registration.update();
    });
    await page.waitForFunction(() => window.workerChanged);
    assert.equal(await page.evaluate(() => window.pendingInputMarker), 'typed text');

    await stop();
    await expectRelease(page, 2, appUrl + '?offline=2');
    assert.deepEqual(errors, []);
  });
}
