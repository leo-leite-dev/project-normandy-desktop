import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(join(fileURLToPath(new URL('.', import.meta.url)), '..'));
const outputDirectory = join(root, 'screenshots', 'project-tabs');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '15427';
const origin = `http://127.0.0.1:${port}`;
const vite = spawn(process.execPath, [join(root, 'node_modules', 'vite', 'bin', 'vite.js'), '--host', '127.0.0.1', '--port', port, '--strictPort'], {
  cwd: root,
  stdio: 'ignore',
  windowsHide: true,
});

let browser;
async function availablePath(name) {
  const base = join(outputDirectory, `${name}.png`);
  try { await access(base); } catch { return base; }
  for (let index = 1; index < 100; index += 1) {
    const candidate = join(outputDirectory, `${name}-${index}.png`);
    try { await access(candidate); } catch { return candidate; }
  }
  throw new Error(`Não há nome de captura livre para ${name}.`);
}

try {
  await mkdir(outputDirectory, { recursive: true });
  await access(edge);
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

  await page.goto(`${origin}/?visual-test=project-tabs`, { waitUntil: 'networkidle' });
  await page.waitForTimeout(700);
  if (!(await page.getByText('PRÉVIA VISUAL · projetos sintéticos').isVisible().catch(() => false))) {
    throw new Error(`A prévia de abas não apareceu. Erros JS: ${errors.join(' | ') || 'nenhum'}. Conteúdo: ${(await page.locator('body').innerText()).slice(0, 1200)}`);
  }
  await page.getByRole('tab', { name: 'painel-atendimento' }).waitFor();
  await page.getByRole('tab', { name: 'api-pedidos' }).waitFor();
  await page.getByRole('tab', { name: 'site-institucional' }).waitFor();
  await page.getByRole('button', { name: /Projetos 3/ }).click();
  await page.getByText('Projetos cadastrados').waitFor();
  await page.screenshot({ path: await availablePath('desktop-final'), animations: 'disabled' });

  await page.setViewportSize({ width: 430, height: 900 });
  await page.goto(`${origin}/?visual-test=project-tabs`, { waitUntil: 'networkidle' });
  await page.getByText('PRÉVIA VISUAL · projetos sintéticos').waitFor({ timeout: 8_000 });
  await page.getByRole('button', { name: /Projetos 3/ }).click();
  await page.getByText('Projetos cadastrados').waitFor();
  await page.screenshot({ path: await availablePath('mobile-final'), animations: 'disabled' });

  if (errors.length) throw new Error(`Erros JavaScript na prévia: ${errors.join(' | ')}`);
  console.log(`Capturas reais da prévia web salvas em ${outputDirectory}. Os nomes são sintéticos e estão identificados como prévia.`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
