import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = join(root, 'screenshots');
const baseUrl = 'http://127.0.0.1:1421/?visual-test=openai-identity';
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '1421', '--strictPort'], {
  cwd: root,
  stdio: 'ignore',
  windowsHide: true,
});

let browser;
try {
  await mkdir(screenshots, { recursive: true });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (vite.exitCode !== null) throw new Error(`Vite encerrou antes de iniciar (código ${vite.exitCode}).`);
    try {
      const response = await fetch('http://127.0.0.1:1421');
      if (response.ok) { ready = true; break; }
    } catch { /* Vite ainda inicializa. */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível na porta de captura.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  for (const viewport of [
    { width: 1480, height: 940, name: 'normandy-openai-identidade-preview-paisagem.png' },
    { width: 430, height: 900, name: 'normandy-openai-identidade-preview-retrato.png' },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.getByText(/PRÉVIA VISUAL — estado de conexão ilustrativo/).waitFor();
    await page.getByText('Conectada', { exact: true }).waitFor();
    const dialog = page.getByRole('dialog', { name: 'Configurações' });
    const bounds = await dialog.boundingBox();
    if (!bounds || bounds.x < 0 || bounds.x + bounds.width > viewport.width + 1) {
      throw new Error(`Configurações excederam a viewport ${viewport.width}px.`);
    }
    await page.screenshot({ path: join(screenshots, viewport.name), animations: 'disabled' });
    console.log(`Captura de prévia visual claramente marcada: ${viewport.name}`);
  }
  if (errors.length) throw new Error(`Erros JavaScript na prévia: ${errors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
