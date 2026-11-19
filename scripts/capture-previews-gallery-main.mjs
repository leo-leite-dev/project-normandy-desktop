import { access, copyFile, mkdir, rm } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const fixtureDirectory = join(root, 'previews-ui');
const screenshotDirectory = join(root, 'screenshots', 'previews-ui-gallery');
const cdpUrl = process.env.NORMANDY_TAURI_CDP_URL ?? 'http://127.0.0.1:9336';
const origin = process.env.NORMANDY_TAURI_DEV_URL ?? 'http://127.0.0.1:1421';

async function availableScreenshotPath(name) {
  const extension = '.png';
  const baseName = name.slice(0, -extension.length);
  for (let suffix = 1; ; suffix += 1) {
    const candidate = join(screenshotDirectory, `${baseName}${suffix === 1 ? '' : `-${suffix}`}${extension}`);
    try { await access(candidate, constants.F_OK); } catch { return candidate; }
  }
}

let browser;
let fixtureCreated = false;
try {
  try {
    await access(fixtureDirectory, constants.F_OK);
    throw new Error('A pasta previews-ui da main já existe; a validação não irá sobrescrevê-la.');
  } catch (error) {
    if (error instanceof Error && error.message.includes('já existe')) throw error;
  }
  await mkdir(fixtureDirectory);
  fixtureCreated = true;
  await copyFile(join(root, 'references', 'layout-landscape.png'), join(fixtureDirectory, 'layout-landscape.png'));
  await copyFile(join(root, 'references', 'normandy-avatar.png'), join(fixtureDirectory, 'normandy-avatar.png'));
  await mkdir(screenshotDirectory, { recursive: true });

  browser = await chromium.connectOverCDP(cdpUrl);
  const page = browser.contexts().flatMap((context) => context.pages())
    .find((candidate) => candidate.url().startsWith(`${origin}/`));
  if (!page) throw new Error(`A janela Tauri da main em ${origin} não foi encontrada.`);
  await page.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__?.invoke), null, { timeout: 15_000 });
  await page.goto(`${origin}/?native-test-project=${encodeURIComponent(root)}`, { waitUntil: 'domcontentloaded' });
  const gallery = page.getByRole('region', { name: 'Previews e screenshots do projeto' });
  await gallery.waitFor({ timeout: 20_000 });
  await page.getByText('layout-landscape.png', { exact: true }).waitFor({ timeout: 20_000 });
  await page.locator('.project-previews-gallery__card img').first().waitFor({ timeout: 20_000 });
  const nativeCheck = await page.evaluate(() => ({
    nativeIpc: Boolean(window.__TAURI_INTERNALS__?.invoke),
    webPreviewLabel: document.body.innerText.includes('Prévia web'),
    imageCount: document.querySelectorAll('.project-previews-gallery__card').length,
    projectName: document.querySelector('.project-select span')?.textContent ?? null,
  }));
  if (!nativeCheck.nativeIpc || nativeCheck.webPreviewLabel || nativeCheck.imageCount < 2) {
    throw new Error(`A galeria não carregou na janela Tauri da main: ${JSON.stringify(nativeCheck)}`);
  }

  await page.setViewportSize({ width: 1480, height: 940 });
  await gallery.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const desktopLayout = await page.evaluate(() => ({ viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth }));
  if (desktopLayout.documentWidth > desktopLayout.viewportWidth + 1) throw new Error(`Layout desktop excede a janela: ${JSON.stringify(desktopLayout)}`);
  const desktop = await availableScreenshotPath('desktop-final.png');
  await page.screenshot({ path: desktop, animations: 'disabled' });

  await page.setViewportSize({ width: 430, height: 932 });
  await gallery.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  const mobileLayout = await page.evaluate(() => ({ viewportWidth: innerWidth, documentWidth: document.documentElement.scrollWidth }));
  if (mobileLayout.documentWidth > mobileLayout.viewportWidth + 1) throw new Error(`Layout mobile excede a janela: ${JSON.stringify(mobileLayout)}`);
  const mobile = await availableScreenshotPath('mobile-final.png');
  await page.screenshot({ path: mobile, animations: 'disabled' });

  console.log(JSON.stringify({ nativeCheck, desktopLayout, mobileLayout, screenshots: { desktop, mobile } }, null, 2));
} finally {
  if (browser) await browser.close();
  if (fixtureCreated) await rm(fixtureDirectory, { recursive: true, force: true });
}
