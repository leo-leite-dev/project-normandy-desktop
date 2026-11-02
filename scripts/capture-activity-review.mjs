import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const screenshots = join(root, 'screenshots');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '1422';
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

  await page.goto(`${origin}/?visual-test=activity-monitor&activity-state=running`, { waitUntil: 'networkidle' });
  await page.getByText(/PRÉVIA VISUAL — atividades e mensagens fictícias/).waitFor();
  await page.getByText('Executando testes', { exact: true }).waitFor();
  await page.screenshot({ path: join(screenshots, 'normandy-atividades-execucao-paisagem.png'), fullPage: true, animations: 'disabled' });
  await page.getByRole('button', { name: /Lendo arquivo/ }).click();
  await page.getByText('src/App.tsx', { exact: true }).waitFor();
  await page.screenshot({ path: join(screenshots, 'normandy-atividade-expandida-paisagem.png'), fullPage: true, animations: 'disabled' });

  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto(`${origin}/?visual-test=activity-monitor&activity-state=failed`, { waitUntil: 'networkidle' });
  await page.getByText(/PRÉVIA VISUAL — atividades e mensagens fictícias/).waitFor();
  await page.getByText('Falhou', { exact: true }).waitFor();
  await page.screenshot({ path: join(screenshots, 'normandy-atividades-falha-retrato.png'), fullPage: true, animations: 'disabled' });

  await page.setViewportSize({ width: 1480, height: 940 });
  await page.goto(`${origin}/?visual-test=activity-monitor&activity-state=completed`, { waitUntil: 'networkidle' });
  await page.getByText(/PRÉVIA VISUAL — atividades e mensagens fictícias/).waitFor();
  await page.getByRole('heading', { name: 'Relatório de prévia' }).waitFor();
  await page.screenshot({ path: join(screenshots, 'normandy-conclusao-final-preview-paisagem.png'), fullPage: true, animations: 'disabled' });

  if (errors.length) throw new Error(`Erros JavaScript na prévia: ${errors.join(' | ')}`);
  console.log('Quatro capturas responsivas criadas. Todas exibem a faixa de prévia fictícia e não iniciam operações Tauri.');
} finally {
  if (browser) await browser.close();
  vite.kill();
}
