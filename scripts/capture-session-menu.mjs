import { spawn } from 'node:child_process';
import { mkdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const output = join(root, 'screenshots', 'normandy-menu-sessao-preview.png');
const port = '1423';
const origin = `http://127.0.0.1:${port}`;
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], { cwd: root, stdio: 'ignore', windowsHide: true });
let browser;
try {
  await mkdir(dirname(output), { recursive: true });
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt += 1) {
    try { if ((await fetch(origin)).ok) { ready = true; break; } } catch { /* aguardando Vite */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível para captura.');
  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 });
  await page.goto(`${origin}/?visual-test=session-menu`, { waitUntil: 'networkidle' });
  await page.getByText(/PRÉVIA VISUAL — sessão fictícia/).waitFor();
  await page.getByRole('button', { name: 'Ações da sessão Sessão de prévia do menu' }).click();
  await page.getByRole('menuitem', { name: 'Excluir permanentemente' }).waitFor();
  await page.screenshot({ path: output, fullPage: true, animations: 'disabled' });
  console.log(`Captura criada: ${output}`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
