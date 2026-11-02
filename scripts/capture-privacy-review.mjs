import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const baseUrl = 'http://127.0.0.1:1420';
const screenshots = join(root, 'screenshots');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', '1420', '--strictPort'], {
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
      const response = await fetch(baseUrl);
      if (response.ok) { ready = true; break; }
    } catch { /* Vite ainda está iniciando. */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível em 127.0.0.1:1420.');

  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 });
  const pageErrors = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));

  const viewports = [
    { width: 430, height: 900, screenshot: 'normandy-revisao-retrato.png' },
    { width: 744, height: 1000, screenshot: 'normandy-layout-744.png' },
    { width: 1280, height: 900, screenshot: 'normandy-layout-1280.png' },
    { width: 1480, height: 940, screenshot: 'normandy-revisao-paisagem.png' },
  ];
  for (const viewport of viewports) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(baseUrl, { waitUntil: 'networkidle' });
    await page.locator('.connection--web_preview').waitFor();
    const dimensions = await page.evaluate(() => ({
      viewport: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
    }));
    if (dimensions.document > dimensions.viewport || dimensions.body > dimensions.viewport) {
      throw new Error(`Overflow horizontal em ${viewport.width}px: ${JSON.stringify(dimensions)}`);
    }
    await page.screenshot({ path: join(screenshots, viewport.screenshot), animations: 'disabled' });
    console.log(`Viewport ${viewport.width}px: sem overflow horizontal; captura ${viewport.screenshot}`);
  }

  for (const viewport of [
    { width: 430, height: 900, screenshot: 'normandy-denuncia-dialogo-retrato.png' },
    { width: 1480, height: 940, screenshot: 'normandy-denuncia-dialogo-paisagem.png' },
  ]) {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.goto(`${baseUrl}/?visual-test=ai-report&report-dialog=1`, { waitUntil: 'networkidle' });
    await page.getByText('PRÉVIA ISOLADA: mensagem fictícia', { exact: false }).waitFor();
    const dialog = page.getByRole('dialog', { name: 'Denunciar resposta de IA' });
    await dialog.waitFor({ state: 'visible' });
    const bounds = await dialog.boundingBox();
    if (!bounds || bounds.x < 0 || bounds.x + bounds.width > viewport.width + 1) {
      throw new Error(`Diálogo excede a largura ${viewport.width}px: ${JSON.stringify(bounds)}`);
    }
    await page.screenshot({ path: join(screenshots, viewport.screenshot), animations: 'disabled' });
    console.log(`Diálogo ${viewport.width}px: dentro da viewport; captura ${viewport.screenshot} (dados fictícios identificados)`);
  }

  if (pageErrors.length) throw new Error(`Erros JavaScript no preview: ${pageErrors.join(' | ')}`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
