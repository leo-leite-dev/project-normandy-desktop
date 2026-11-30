import { access, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const screenshotDirectory = path.join(projectRoot, 'screenshots', 'lazy-loading-modules');
const cdpPort = Number(process.argv[2] ?? '9354');

async function availablePath(name) {
  const candidate = path.join(screenshotDirectory, `${name}-final.png`);
  try {
    await access(candidate);
    for (let index = 2; ; index += 1) {
      const incremented = path.join(screenshotDirectory, `${name}-final-${index}.png`);
      try { await access(incremented); } catch { return incremented; }
    }
  } catch {
    return candidate;
  }
}

await mkdir(screenshotDirectory, { recursive: true });
const browser = await chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
try {
  const page = browser.contexts().flatMap((context) => context.pages()).find((candidate) => candidate.url().startsWith('http://127.0.0.1:1464'));
  if (!page) throw new Error('A janela Tauri QA isolada não foi encontrada no CDP.');
  const originalViewport = page.viewportSize();
  try {
    await page.getByRole('navigation', { name: 'Navegação principal' }).getByRole('button', { name: 'Chat' }).click();
    await page.getByRole('navigation', { name: 'Navegação principal' }).waitFor();
    await page.waitForTimeout(1_000);
    await page.setViewportSize({ width: 1480, height: 940 });
    const desktop = await availablePath('desktop');
    await page.screenshot({ path: desktop, animations: 'disabled' });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(350);
    const mobile = await availablePath('mobile');
    await page.screenshot({ path: mobile, animations: 'disabled' });
    console.log(JSON.stringify({ desktop, mobile, viewport: [1480, 940, 390, 844], source: 'Tauri QA isolada via WebView2/CDP' }, null, 2));
  } finally {
    if (originalViewport) await page.setViewportSize(originalViewport);
  }
} finally {
  await browser.close();
}
