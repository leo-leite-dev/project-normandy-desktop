import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const output = join(root, 'screenshots', process.argv[2] ?? 'normandy-qa-integration');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '1425';
const origin = `http://127.0.0.1:${port}`;
const server = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: root, stdio: 'ignore', windowsHide: true });
let browser;
try {
  await mkdir(output, { recursive: true });
  let ready = false;
  for (let i = 0; i < 60; i += 1) {
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch { /* wait */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite QA preview did not become ready on port 1425.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const capture of [{ name: 'desktop-final.png', width: 1480, height: 940 }, { name: 'mobile-final.png', width: 390, height: 844 }]) {
    await page.setViewportSize({ width: capture.width, height: capture.height });
    await page.goto(`${origin}/?visual-test=openai-identity`, { waitUntil: 'domcontentloaded' });
    await page.getByRole('heading', { name: 'Normandy QA' }).waitFor();
    await page.getByLabel('Endpoint Worker local (IP loopback)').waitFor();
    await page.getByLabel('Token NORMANDY_QA_BRIDGE_TOKEN').waitFor();
    if (process.argv[3] === 'model-default') {
      await page.locator('.settings-dialog').evaluate((element) => { element.scrollTop = element.scrollHeight; });
      const modelSelect = page.getByLabel('Modelo padrão');
      await modelSelect.waitFor();
      if (await modelSelect.inputValue() !== 'gpt-6-luna') throw new Error('GPT-6 Luna is not selected as the project default in the preview.');
    }
    await page.screenshot({ path: join(output, capture.name), fullPage: true, animations: 'disabled' });
  }
  if (errors.length) throw new Error(errors.join(' | '));
  console.log('Desktop/mobile screenshots captured from the running Normandy Vite web preview; native Tauri was not involved.');
} finally {
  if (browser) await browser.close();
  server.kill();
}
