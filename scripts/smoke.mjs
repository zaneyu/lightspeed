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

  const unexpected = errors.filter(message => /shader:|link:|Uncaught/i.test(message));
  if (unexpected.length) throw new Error(`browser errors:\n${unexpected.join('\n')}`);
  console.log(`Smoke passed: mean canvas brightness ${brightness.toFixed(3)}; pressed ${keys.length} controls and Escape.`);
} finally {
  await browser?.close();
  preview.kill('SIGTERM');
}
