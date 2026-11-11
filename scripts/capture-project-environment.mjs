import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = join(root, 'screenshots');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '1433';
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
  if (!ready) throw new Error('Vite não ficou disponível na porta de captura.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(`${origin}/preview-project-environment.html`, { waitUntil: 'networkidle' });
  await page.getByRole('region', { name: 'Ambiente do Projeto' }).waitFor();
  await page.getByText('Em execução · worktree verificada').waitFor();
  await page.getByRole('region', { name: 'Ambiente do Projeto' }).screenshot({ path: join(screenshots, 'normandy-ambiente-projeto-desktop.png'), animations: 'disabled' });
  await page.screenshot({ path: join(screenshots, 'normandy-ambiente-projeto-desktop-completo.png'), fullPage: true, animations: 'disabled' });

  await page.setViewportSize({ width: 430, height: 900 });
  await page.screenshot({ path: join(screenshots, 'normandy-ambiente-projeto-retrato.png'), fullPage: true, animations: 'disabled' });

  if (errors.length) throw new Error(`Erros JavaScript na prévia: ${errors.join(' | ')}`);
  console.log('Capturas do painel Ambiente do Projeto criadas em screenshots/ (prévia web com dados fixados, sem operações Tauri reais).');
} finally {
  if (browser) await browser.close();
  vite.kill();
}
