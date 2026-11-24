import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = join(root, 'screenshots', 'task-continuation');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '1424';
const origin = `http://127.0.0.1:${port}`;
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], {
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
      const response = await fetch(origin);
      if (response.ok) { ready = true; break; }
    } catch { /* Vite ainda inicializa. */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível na porta isolada 1424.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const url = `${origin}/?visual-test=task-continuation&activity-state=completed`;

  for (const capture of [
    { name: 'desktop-final.png', width: 1480, height: 940 },
    { name: 'mobile-final.png', width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: capture.width, height: capture.height });
    await page.goto(url, { waitUntil: 'domcontentloaded' });
    await page.getByText(/PRÉVIA VISUAL — atividades e mensagens fictícias/).waitFor();
    await page.getByText(/checklist e checkpoint sintéticos/).waitFor();
    await page.getByText('Turno encerrado · tarefa incompleta').waitFor({ timeout: 5_000 }).catch(async () => {
      throw new Error(`O painel de continuidade não estabilizou. Texto visível: ${(await page.locator('body').innerText()).slice(0, 2_000)}`);
    });
    await page.getByRole('button', { name: 'Autorizar até 3 continuações' }).waitFor();
    if (capture.width < 600) {
      await page.locator('.task-progress-panel').evaluate((element) => element.scrollIntoView({ block: 'center' }));
      await page.locator('.task-progress-panel__body').evaluate((element) => { element.scrollTop = element.scrollHeight; });
    }
    await page.screenshot({ path: join(screenshots, capture.name), fullPage: capture.width > 600, animations: 'disabled' });
  }
  if (errors.length) throw new Error(`Erros JavaScript na prévia: ${errors.join(' | ')}`);
  console.log('Capturas web desktop/mobile concluídas em estado sintético explicitamente identificado; nenhuma inferência ou execução Tauri ocorreu.');
} finally {
  if (browser) await browser.close();
  vite.kill();
}
