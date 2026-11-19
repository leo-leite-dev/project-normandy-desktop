import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { spawn } from 'node:child_process';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(fileURLToPath(new URL('..', import.meta.url)));
const outputDirectory = join(root, 'screenshots', 'chat-question-forms');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '1427';
const origin = `http://127.0.0.1:${port}`;
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], {
  cwd: root,
  stdio: 'ignore',
  windowsHide: true,
});

function availablePath(name) {
  const path = join(outputDirectory, name);
  if (!existsSync(path)) return path;
  const extension = name.lastIndexOf('.');
  const stem = name.slice(0, extension);
  const suffix = name.slice(extension);
  for (let index = 1; index < 100; index += 1) {
    const candidate = join(outputDirectory, `${stem}-${index}${suffix}`);
    if (!existsSync(candidate)) return candidate;
  }
  throw new Error(`Não foi possível escolher um nome livre para ${name}.`);
}

let browser;
try {
  await mkdir(outputDirectory, { recursive: true });
  let ready = false;
  for (let attempt = 0; attempt < 80; attempt += 1) {
    if (vite.exitCode !== null) throw new Error(`Vite encerrou antes de iniciar (código ${vite.exitCode}).`);
    try {
      if ((await fetch(origin)).ok) { ready = true; break; }
    } catch { /* Vite ainda inicializa. */ }
    await delay(250);
  }
  if (!ready) throw new Error('Vite não ficou disponível na porta de captura.');

  browser = await chromium.launch({ executablePath: edge, headless: true });
  const page = await browser.newPage({ viewport: { width: 1440, height: 1200 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  const url = `${origin}/?visual-test=question-form`;
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByText(/PRÉVIA VISUAL — formulário sintético/).waitFor();
  await page.getByText('O agente precisa de uma resposta', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Responder e continuar' }).waitFor();
  await page.screenshot({ path: availablePath('desktop-final.png'), fullPage: true, animations: 'disabled' });

  await page.setViewportSize({ width: 430, height: 1200 });
  await page.goto(url, { waitUntil: 'networkidle' });
  await page.getByText(/PRÉVIA VISUAL — formulário sintético/).waitFor();
  await page.getByText('O agente precisa de uma resposta', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Responder e continuar' }).waitFor();
  await page.screenshot({ path: availablePath('mobile-final.png'), fullPage: true, animations: 'disabled' });

  if (errors.length) throw new Error(`Erros JavaScript na captura: ${errors.join(' | ')}`);
  console.log(`Capturas da prévia web: ${outputDirectory}`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
