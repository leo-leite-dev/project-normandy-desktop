import { access, mkdir } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const outputDirectory = join(root, 'screenshots', 'ai-orchestrator-runs');
const cdpUrl = process.env.NORMANDY_TAURI_CDP_URL ?? 'http://127.0.0.1:9341';
const origin = process.env.NORMANDY_TAURI_DEV_URL ?? 'http://127.0.0.1:1450';

async function availablePath(name) {
  for (let suffix = 1; ; suffix += 1) {
    const candidate = join(outputDirectory, `${name}${suffix === 1 ? '' : `-${suffix}`}.png`);
    try { await access(candidate, constants.F_OK); } catch { return candidate; }
  }
}

let browser;
let page;
let wasOpened = false;
let originalViewport;
try {
  await mkdir(outputDirectory, { recursive: true });
  browser = await chromium.connectOverCDP(cdpUrl);
  page = browser.contexts().flatMap((context) => context.pages())
    .find((candidate) => candidate.url().startsWith(`${origin}/`));
  if (!page || (await page.title()) !== 'Normandy Desktop') {
    throw new Error(`A janela Tauri executada em ${origin} não foi encontrada.`);
  }
  await page.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__?.invoke), null, { timeout: 10_000 });
  originalViewport = page.viewportSize();
  const trigger = page.getByRole('button', { name: 'Abrir AI Orchestrator' });
  await trigger.waitFor({ timeout: 10_000 });
  if (await trigger.isDisabled()) throw new Error('O Orchestrator está desabilitado na janela QA atual.');
  await trigger.click();
  wasOpened = true;
  const runs = page.getByRole('region', { name: 'Execuções persistidas' });
  await runs.waitFor({ timeout: 10_000 });
  await page.getByText('Runs salvos neste projeto/worktree', { exact: true }).waitFor({ timeout: 10_000 });
  await page.waitForTimeout(500);
  const pageState = await page.evaluate(() => ({
    nativeIpc: Boolean(window.__TAURI_INTERNALS__?.invoke),
    title: document.title,
    runRegion: document.querySelector('.ai-orchestrator-runs')?.innerText ?? '',
    error: [...document.querySelectorAll('[role="status"]')].map((item) => item.textContent ?? '')
      .find((text) => text.includes('Não foi possível recuperar os runs')) ?? null,
  }));
  if (!pageState.nativeIpc || pageState.error) throw new Error(`A consulta nativa de runs falhou: ${pageState.error ?? 'IPC indisponível'}`);

  await page.setViewportSize({ width: 1480, height: 940 });
  await runs.screenshot({ path: await availablePath('desktop-final'), animations: 'disabled' });
  await page.setViewportSize({ width: 430, height: 932 });
  await runs.screenshot({ path: await availablePath('mobile-final'), animations: 'disabled' });
  console.log(JSON.stringify({ pageState, screenshots: outputDirectory }, null, 2));
} finally {
  if (page && originalViewport) await page.setViewportSize(originalViewport).catch(() => undefined);
  if (page && wasOpened) await page.getByRole('button', { name: /Fechar Orchestrator/ }).click().catch(() => undefined);
  if (browser) await browser.close();
}
