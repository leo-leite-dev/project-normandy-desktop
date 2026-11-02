import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = join(root, 'screenshots');
const port = '1424';
const origin = `http://127.0.0.1:${port}`;
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: root, stdio: 'ignore', windowsHide: true });
let browser;
try {
  await mkdir(screenshots, { recursive: true });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch { /* aguardando Vite */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível para captura.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 });
  await page.goto(`${origin}/?visual-test=project-instructions`, { waitUntil: 'networkidle' });
  await page.getByRole('button', { name: 'Instruções da IA AGENTS.md' }).click();
  await page.getByRole('heading', { name: 'Instruções da IA' }).waitFor();
  await page.screenshot({ path: join(screenshots, 'normandy-instrucoes-projeto-preview.png'), fullPage: true, animations: 'disabled' });
  await page.goto(`${origin}/?visual-test=personal-personality`, { waitUntil: 'networkidle' });
  await page.getByRole('heading', { name: 'Personalidade da Normandy' }).waitFor();
  await page.screenshot({ path: join(screenshots, 'normandy-personalidade-preview.png'), fullPage: true, animations: 'disabled' });
  console.log('Capturas ilustrativas dos editores de instruções criadas.');
} finally {
  if (browser) await browser.close();
  vite.kill();
}
