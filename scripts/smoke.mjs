import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const port = await new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    if (!address || typeof address === 'string') return reject(new Error('could not allocate preview port'));
    server.close(error => error ? reject(error) : resolve(address.port));
  });
});
const origin = `http://127.0.0.1:${port}`;
const cameraTimeoutMs = 180_000;
const tourTimeoutMs = 100_000;
const preview = spawn('npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--port', String(port), '--strictPort'], {
  stdio: 'inherit',
  env: process.env,
});
let browser;

async function waitForPreview() {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (preview.exitCode !== null) throw new Error(`vite preview exited with code ${preview.exitCode}`);
    try {
      const response = await fetch(origin);
      if (response.ok) return;
    } catch { /* preview is still starting */ }
    await delay(100);
  }
  throw new Error('vite preview did not start within 10 seconds');
}

function pixelDifference(a, b, rect = { x: 0, y: 0, width: a.width, height: a.height }) {
  let sum = 0;
  let count = 0;
  for (let y = rect.y; y < rect.y + rect.height; y++) {
    for (let x = rect.x; x < rect.x + rect.width; x++) {
      const i = (y * a.width + x) * 4;
      for (let c = 0; c < 3; c++) { sum += Math.abs(a.data[i + c] - b.data[i + c]) / 255; count++; }
    }
  }
  return sum / count;
}

async function checkFrozenScene(browser, errors) {
  // Keep the software-rendered canvas small so screenshot capture latency does
  // not move the checks past the far wall's arrival time on slower machines.
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } });
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()); });
  page.on('pageerror', error => errors.push(`Uncaught: ${error.message}`));
  await page.goto(`${origin}/?source=scene`, { waitUntil: 'networkidle' });
  await page.waitForFunction(() => document.querySelector('#stats')?.textContent.includes('Memory 6.0 s'), null, { timeout: 60_000 });
  await page.keyboard.press('p');

  await page.waitForTimeout(1000);
  const farAt1 = PNG.sync.read(await page.locator('#view').screenshot());
  await page.waitForTimeout(500);
  const nearAt15 = PNG.sync.read(await page.locator('#view').screenshot());
  await page.waitForTimeout(1500);
  const farAt3 = PNG.sync.read(await page.locator('#view').screenshot());
  const rect = (x, y, width, height, image = farAt1) => ({
    x: Math.round(x * image.width), y: Math.round(y * image.height),
    width: Math.round(width * image.width), height: Math.round(height * image.height),
  });
  const farClock = rect(0.43, 0.30, 0.14, 0.22);
  const nearClock = rect(0.17, 0.12, 0.22, 0.40);
  const farChange = pixelDifference(farAt1, farAt3, farClock);
  const nearChange = pixelDifference(nearAt15, farAt3, nearClock);
  if (!(farChange > 0.01)) throw new Error(`far clock changed too little between +1 s and +3 s (${farChange.toFixed(4)})`);
  if (!(nearChange < 0.005)) throw new Error(`near clock did not settle by +1.5 s (${nearChange.toFixed(4)})`);

  await page.locator('#view').screenshot({ path: 'docs/evidence/stop-the-world.png' });
  await page.waitForTimeout(3500);
  const at65 = PNG.sync.read(await page.locator('#view').screenshot());
  await page.waitForTimeout(1000);
  const at75 = PNG.sync.read(await page.locator('#view').screenshot());
  const settledChange = pixelDifference(at65, at75);
  if (!(settledChange < 0.01)) throw new Error(`frame kept changing after +6.5 s (${settledChange.toFixed(4)})`);

  await page.keyboard.press('d');
  await page.waitForTimeout(250);
  const dopplerOff = PNG.sync.read(await page.locator('#view').screenshot());
  const candidates = [];
  for (let y = Math.round(at65.height * 0.48); y < Math.round(at65.height * 0.82); y++) {
    for (let x = Math.round(at65.width * 0.58); x < Math.round(at65.width * 0.84); x++) {
      const i = (y * at65.width + x) * 4;
      const r = dopplerOff.data[i], g = dopplerOff.data[i + 1], b = dopplerOff.data[i + 2];
      if (Math.min(r, g, b) > 185 && Math.max(r, g, b) - Math.min(r, g, b) < 24) candidates.push({ x, y, i });
    }
  }
  if (!candidates.length) throw new Error('could not locate the white ball for the Doppler-off check');
  const centreX = candidates.reduce((sum, point) => sum + point.x, 0) / candidates.length;
  const centreY = candidates.reduce((sum, point) => sum + point.y, 0) / candidates.length;
  const centre = candidates.reduce((best, point) => Math.hypot(point.x - centreX, point.y - centreY) < Math.hypot(best.x - centreX, best.y - centreY) ? point : best);
  const patchMedian = (image, x, y, channel) => {
    const values = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      values.push(image.data[((y + dy) * image.width + x + dx) * 4 + channel]);
    }
    values.sort((a, b) => a - b);
    return values[4];
  };
  const mismatch = Math.max(...[0, 1, 2].map(c => {
    const frozen = patchMedian(at65, centre.x, centre.y, c);
    const dopplerOffValue = patchMedian(dopplerOff, centre.x, centre.y, c);
    return Math.abs(frozen - dopplerOffValue) / Math.max(dopplerOffValue, 1);
  }));
  if (!(mismatch < 0.02)) throw new Error(`settled white-ball pixel differs from Doppler-off by ${(mismatch * 100).toFixed(2)}%`);

  await page.keyboard.press('p');
  await page.waitForFunction(() => !document.querySelector('#caption')?.textContent.includes('The world stopped'), null, { timeout: 2_000 });

  console.log(`Freeze pixels passed: far clock ${farChange.toFixed(3)}, near clock ${nearChange.toFixed(4)}, settled frame ${settledChange.toFixed(4)}, white ball ${mismatch.toFixed(4)}.`);
  await page.close();
}

try {
  await waitForPreview();
  browser = await chromium.launch({
    headless: true,
    args: [
      '--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader',
      '--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream',
    ],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });

  function collectErrors(page, stage) {
    const errors = [];
    let expectedClose = false;
    page.on('console', message => {
      if (message.type() === 'error') errors.push(`${stage}: ${message.text()}`);
    });
    page.on('pageerror', error => errors.push(`${stage}: uncaught: ${error.message}`));
    page.on('crash', () => errors.push(`${stage}: page crashed`));
    page.on('close', () => {
      if (!expectedClose) errors.push(`${stage}: page closed unexpectedly`);
    });
    return { errors, expectClose: () => { expectedClose = true; } };
  }

  function relevantErrors(errors) {
    return errors.filter(message => /shader:|link:|Uncaught|page crashed|closed unexpectedly/i.test(message));
  }

  async function canvasBrightness(page) {
    const screenshot = PNG.sync.read(await page.locator('#view').screenshot());
    let brightness = 0;
    for (let i = 0; i < screenshot.data.length; i += 4) {
      brightness += (screenshot.data[i] + screenshot.data[i + 1] + screenshot.data[i + 2]) / (3 * 255);
    }
    return brightness / (screenshot.width * screenshot.height);
  }

  async function assertCameraPipeline(page, errors, label) {
    const stats = await page.locator('#stats').innerText();
    if (!/Depth\s+\d+\s+fps/.test(stats)) {
      throw new Error(`${label}: depth stats were not available: ${stats}`);
    }
    const unexpected = relevantErrors(errors);
    if (unexpected.length) throw new Error(`${label}: browser errors:\n${unexpected.join('\n')}`);
    const brightness = await canvasBrightness(page);
    if (!(brightness > 0.05)) {
      throw new Error(`${label}: canvas mean brightness ${brightness.toFixed(4)} is not above 0.05`);
    }
    return brightness;
  }

  // Camera source: the model and runtime must both be served from this build.
  const cameraPage = await context.newPage();
  const cameraStage = collectErrors(cameraPage, 'camera');
  const cameraErrors = cameraStage.errors;
  await cameraPage.addInitScript(() => {
    const descriptor = Object.getOwnPropertyDescriptor(Worker.prototype, 'onmessage');
    if (!descriptor?.set || !descriptor.get) throw new Error('smoke: Worker.onmessage is not instrumentable');
    Object.defineProperty(Worker.prototype, 'onmessage', {
      configurable: descriptor.configurable,
      enumerable: descriptor.enumerable,
      get() { return descriptor.get.call(this); },
      set(listener) {
        const wrapped = typeof listener === 'function' ? function (event) {
          if (event?.data?.type === 'depth') {
            (window.__smokeDepthMessages ||= []).push(performance.now());
          }
          return listener.call(this, event);
        } : listener;
        return descriptor.set.call(this, wrapped);
      },
    });
  });
  await cameraPage.goto(`${origin}/?source=camera`, { waitUntil: 'networkidle' });
  try {
    await cameraPage.waitForFunction(() => (window.__smokeDepthMessages || []).length > 0, null, { timeout: cameraTimeoutMs });
  } catch {
    const status = await cameraPage.locator('#status').innerText().catch(() => '');
    const stats = await cameraPage.locator('#stats').innerText().catch(() => '');
    throw new Error(`camera: timed out waiting for a depth worker message after ${cameraTimeoutMs / 1000}s; status: ${status || '(empty)'}; stats: ${stats || '(empty)'}; browser errors:\n${relevantErrors(cameraErrors).join('\n') || '(none)'}`);
  }

  // Hold the running camera pipeline for the full shader/uncaught-error window.
  const cameraWindowStart = await cameraPage.evaluate(() => performance.now());
  await cameraPage.waitForTimeout(20_000);
  const cameraWindowEnd = await cameraPage.evaluate(() => performance.now());
  const depthFlow = await cameraPage.evaluate(({ start, end }) => {
    const messages = window.__smokeDepthMessages || [];
    return {
      total: messages.filter(at => at >= start && at <= end).length,
      recent: messages.filter(at => at >= end - 5_000 && at <= end).length,
      durationSeconds: (end - start) / 1000,
    };
  }, { start: cameraWindowStart, end: cameraWindowEnd });
  const depthRate = depthFlow.total / depthFlow.durationSeconds;
  if (depthFlow.recent === 0 || depthRate < 0.4) {
    throw new Error(`camera: depth worker stalled during 20 s window; ${depthFlow.total} depth messages overall (${depthRate.toFixed(2)}/s), ${depthFlow.recent} in the last 5 s`);
  }
  const cameraBrightness = await assertCameraPipeline(cameraPage, cameraErrors, 'camera after 20 s');

  // Freeze in outside view, check the still-rendered camera image, then unfreeze.
  await cameraPage.keyboard.press('o');
  await cameraPage.waitForTimeout(250);
  await cameraPage.keyboard.press('p');
  await cameraPage.waitForFunction(() => document.querySelector('#caption')?.textContent.includes('The world stopped'), null, { timeout: 2_000 });
  const frozenCameraBrightness = await assertCameraPipeline(cameraPage, cameraErrors, 'camera frozen in outside view');
  const frozenViewState = await cameraPage.evaluate(() => ({
    outside: document.querySelector('[data-toggle="outside"]')?.getAttribute('aria-pressed'),
    timemap: document.querySelector('[data-toggle="timemap"]')?.getAttribute('aria-pressed'),
  }));
  if (frozenViewState.outside !== 'true') {
    throw new Error(`camera: outside view was not active during freeze: ${JSON.stringify(frozenViewState)}`);
  }

  await cameraPage.keyboard.press('p');
  await cameraPage.waitForFunction(() => !document.querySelector('#caption')?.textContent.includes('The world stopped'), null, { timeout: 2_000 });
  const unfreezeStart = await cameraPage.evaluate(() => performance.now());
  await cameraPage.waitForTimeout(5_200);
  const unfreezeEnd = await cameraPage.evaluate(() => performance.now());
  const postUnfreezeDepth = await cameraPage.evaluate(({ start, end }) => {
    const messages = window.__smokeDepthMessages || [];
    return messages.filter(at => at >= end - 5_000 && at <= end && at >= start).length;
  }, { start: unfreezeStart, end: unfreezeEnd });
  if (postUnfreezeDepth === 0) throw new Error('camera: depth worker sent no messages in the last 5 s after unfreezing');

  await cameraPage.keyboard.press('t');
  await cameraPage.waitForTimeout(250);
  const postControlsBrightness = await assertCameraPipeline(cameraPage, cameraErrors, 'camera after unfreeze and time map');
  const cameraViewState = await cameraPage.evaluate(() => ({
    outside: document.querySelector('[data-toggle="outside"]')?.getAttribute('aria-pressed'),
    timemap: document.querySelector('[data-toggle="timemap"]')?.getAttribute('aria-pressed'),
  }));
  if (cameraViewState.outside !== 'true' || cameraViewState.timemap !== 'true') {
    throw new Error(`camera: outside/time map controls were not active: ${JSON.stringify(cameraViewState)}`);
  }
  cameraStage.expectClose();
  await cameraPage.close();

  // Keep the existing scene smoke checks and keyboard coverage.
  const page = await context.newPage();
  const sceneStage = collectErrors(page, 'scene');
  const errors = sceneStage.errors;

  await page.goto(`${origin}/?source=scene`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  const brightness = await canvasBrightness(page);
  if (!(brightness > 0.05)) throw new Error(`canvas mean brightness ${brightness.toFixed(4)} is not above 0.05`);

  const keys = [
    'Space', 'a', 'g', '1', '2', '3', '4', '5', 'ArrowLeft', 'ArrowRight',
    'd', 's', 't', 'z', 'm', 'n', 'v', 'o', 'Shift+o', 'i', 'k', 'j', 'l',
    'c', 'f', 'h',
  ];
  for (const key of keys) {
    await page.keyboard.press(key);
    await page.waitForTimeout(250);
  }
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  sceneStage.expectClose();
  await page.close();

  await checkFrozenScene(browser, errors);

  const unexpected = relevantErrors(errors);
  if (unexpected.length) throw new Error(`browser errors:\n${unexpected.join('\n')}`);

  // Run the complete guided tour in a fresh test-room page. Instrument the
  // renderer's flash-age uniform so the check counts actual flash triggers.
  const tourPage = await context.newPage();
  await tourPage.addInitScript(() => {
    const names = new WeakMap();
    const originalGetUniformLocation = WebGL2RenderingContext.prototype.getUniformLocation;
    const originalUniform1f = WebGL2RenderingContext.prototype.uniform1f;
    WebGL2RenderingContext.prototype.getUniformLocation = function (program, name) {
      const location = originalGetUniformLocation.call(this, program, name);
      if (location) names.set(location, name);
      return location;
    };
    WebGL2RenderingContext.prototype.uniform1f = function (location, value) {
      if (names.get(location) === 'uFlashAge') {
        const previous = window.__smokeLastFlashAge;
        if (typeof previous === 'number' && value + 0.05 < previous) {
          window.__smokeFlashEvents = (window.__smokeFlashEvents || 0) + 1;
        }
        window.__smokeLastFlashAge = value;
      }
      return originalUniform1f.call(this, location, value);
    };
  });
  const tourStage = collectErrors(tourPage, 'tour');
  const tourErrors = tourStage.errors;
  await tourPage.goto(`${origin}/?source=scene`, { waitUntil: 'networkidle' });
  await tourPage.keyboard.press('g');
  await tourPage.waitForFunction(() => document.querySelector('#tour')?.hidden === true, null, { timeout: tourTimeoutMs });
  await tourPage.waitForTimeout(500);

  const tourState = await tourPage.evaluate(() => ({
    split: document.querySelector('[data-toggle="split"]')?.getAttribute('aria-pressed'),
    timemap: document.querySelector('[data-toggle="timemap"]')?.getAttribute('aria-pressed'),
    fly: document.querySelector('[data-toggle="fly"]')?.getAttribute('aria-pressed'),
    flightReadoutHidden: document.querySelector('#flight-readout')?.hidden,
    flashEvents: window.__smokeFlashEvents || 0,
  }));
  if (tourState.split !== 'false' || tourState.timemap !== 'false' || tourState.fly !== 'false' || !tourState.flightReadoutHidden) {
    throw new Error(`tour: did not end in the default view/flight state: ${JSON.stringify(tourState)}`);
  }
  if (tourState.flashEvents !== 2) throw new Error(`tour: expected 2 flashes, observed ${tourState.flashEvents}`);
  const tourUnexpected = relevantErrors(tourErrors);
  if (tourUnexpected.length) throw new Error(`tour browser errors:\n${tourUnexpected.join('\n')}`);

  tourStage.expectClose();
  await tourPage.close();
  console.log(`Smoke passed: camera depth online; 20 s clean at ${depthRate.toFixed(2)} depth messages/s (${depthFlow.recent} in the last 5 s); froze and unfroze with P; frozen outside brightness ${frozenCameraBrightness.toFixed(3)}; ${postUnfreezeDepth} depth messages in the last 5 s after unfreeze; brightness ${cameraBrightness.toFixed(3)} then ${postControlsBrightness.toFixed(3)}; scene brightness ${brightness.toFixed(3)}; pressed ${keys.length} controls and Escape; guided tour completed with 2 flashes and default view/flight.`);
} finally {
  await browser?.close();
  preview.kill('SIGTERM');
}
