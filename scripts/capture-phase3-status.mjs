import { access, mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(join(fileURLToPath(new URL('.', import.meta.url)), '..'));
const outputDirectory = join(root, 'screenshots', 'phase3-task-operation-status');
const endpoint = process.env.NORMANDY_PHASE3_CDP_ENDPOINT ?? 'http://127.0.0.1:9226';
const devUrl = process.env.NORMANDY_PHASE3_DEV_URL ?? 'http://127.0.0.1:1424/';

async function availablePath(name) {
  const base = join(outputDirectory, `${name}.png`);
  try { await access(base); } catch { return base; }
  for (let index = 1; index < 100; index += 1) {
    const candidate = join(outputDirectory, `${name}-${index}.png`);
    try { await access(candidate); } catch { return candidate; }
  }
  throw new Error(`Não há nome de captura livre para ${name}.`);
}

const browser = await chromium.connectOverCDP(endpoint);
try {
  const page = browser.contexts().flatMap((context) => context.pages())
    .find((candidate) => candidate.url().startsWith(devUrl));
  if (!page) throw new Error('A janela Tauri de validação final não está aberta no endpoint CDP.');
  const terminalStatus = await page.locator('.session-status-panel').innerText().catch(() => '');
  if (!terminalStatus.includes('Tarefa concluída')) {
    throw new Error('A interface nativa ainda não está em estado terminal bem-sucedido.');
  }
  await mkdir(outputDirectory, { recursive: true });
  await page.screenshot({ path: await availablePath('desktop-final'), animations: 'disabled' });
  await page.setViewportSize({ width: 430, height: 900 });
  await page.waitForTimeout(250);
  await page.screenshot({ path: await availablePath('mobile-final'), animations: 'disabled' });
  console.log(`Capturas da janela Tauri salvas em ${outputDirectory}.`);
} finally {
  await browser.close();
}
