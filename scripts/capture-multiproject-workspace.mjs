import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';

const root = resolve(join(fileURLToPath(new URL('.', import.meta.url)), '..'));
const outputDirectory = join(root, 'screenshots', 'multiproject-workspace');
const edge = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe');
const port = '15431';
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

async function openThreeProjectCards(page) {
  const names = ['painel-atendimento', 'api-pedidos', 'site-institucional'];
  for (const name of names) {
    const openValues = await page.locator('.workspace-slot:not(.workspace-slot--empty):not(.workspace-slot--invalid) select[aria-label^="Projeto do card"]').evaluateAll((selects) => selects.map((select) => select.selectedOptions[0]?.textContent ?? ''));
    if (openValues.includes(name)) continue;
    const empty = page.locator('.workspace-slot--empty').first();
    if (!(await empty.count())) break;
    await empty.getByLabel(/^Projeto para slot /).selectOption({ label: name });
    await empty.getByRole('button', { name: 'Abrir conversa' }).evaluate((button) => button.click());
    await page.waitForTimeout(250);
  }
  const finalCards = await page.locator('.workspace-slot:not(.workspace-slot--empty):not(.workspace-slot--invalid)').count();
  if (finalCards < 3) {
    const body = (await page.locator('body').innerText()).slice(0, 800);
    throw new Error(`Esperava 3 cards preenchidos, encontrou ${finalCards}. Conteúdo: ${body}`);
  }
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
  const page = await browser.newPage({ viewport: { width: 1680, height: 1000 }, deviceScaleFactor: 1 });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto(`${origin}/?visual-test=project-tabs`, { waitUntil: 'networkidle' });
  await page.locator('.workspace-grid').waitFor({ timeout: 15_000 });
  await page.getByLabel('Workspace multiprojetos 3 por 2').waitFor({ timeout: 10_000 });
  await openThreeProjectCards(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: await availablePath('desktop-final'), animations: 'disabled' });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/?visual-test=project-tabs`, { waitUntil: 'networkidle' });
  await page.locator('.workspace-grid').waitFor({ timeout: 15_000 });
  await openThreeProjectCards(page);
  await page.waitForTimeout(400);
  await page.screenshot({ path: await availablePath('mobile-final'), animations: 'disabled' });

  if (errors.length) throw new Error(`Erros JavaScript na prévia: ${errors.join(' | ')}`);
  console.log(`Capturas do Workspace Multiprojetos 3×2 salvas em ${outputDirectory}.`);
} finally {
  if (browser) await browser.close();
  vite.kill();
}
