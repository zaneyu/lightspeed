import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';

const origin = 'http://127.0.0.1:4176';
const preview = spawn('npm', ['run', 'preview', '--', '--host', '127.0.0.1', '--strictPort'], {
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
  const mismatch = Math.max(...[0, 1, 2].map(c => Math.abs(at65.data[centre.i + c] - dopplerOff.data[centre.i + c]) / Math.max(dopplerOff.data[centre.i + c], 1)));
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
    args: ['--enable-unsafe-swiftshader', '--use-gl=angle', '--use-angle=swiftshader'],
  });
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = [];
  page.on('console', message => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', error => errors.push(`Uncaught: ${error.message}`));

  await page.goto(`${origin}/?source=scene`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(3000);

  const screenshot = PNG.sync.read(await page.locator('#view').screenshot());
  let brightness = 0;
  for (let i = 0; i < screenshot.data.length; i += 4) {
    brightness += (screenshot.data[i] + screenshot.data[i + 1] + screenshot.data[i + 2]) / (3 * 255);
  }
  brightness /= screenshot.width * screenshot.height;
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
  await page.close();

  await checkFrozenScene(browser, errors);

  const unexpected = errors.filter(message => /shader:|link:|Uncaught/i.test(message));
  if (unexpected.length) throw new Error(`browser errors:\n${unexpected.join('\n')}`);
  console.log(`Smoke passed: mean canvas brightness ${brightness.toFixed(3)}; pressed ${keys.length} controls and Escape.`);
} finally {
  await browser?.close();
  preview.kill('SIGTERM');
}
