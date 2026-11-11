import { mkdir } from 'node:fs/promises';
import { dirname, resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cdpUrl = process.argv[2] ?? 'http://127.0.0.1:9335';
const outputDirectory = resolve(process.argv[3] ?? 'artifacts/tauri-v2/workspace-layout-review');
await mkdir(outputDirectory, { recursive: true });

const browser = await chromium.connectOverCDP(cdpUrl);
try {
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages.find((candidate) => candidate.url().startsWith('http://127.0.0.1:1432/'));
  if (!page) throw new Error(`A WebView Tauri DEV isolada não foi encontrada. Páginas: ${pages.map((candidate) => candidate.url()).join(', ')}`);
  await page.bringToFront();
  await page.setViewportSize({ width: 1480, height: 940 });
  await page.waitForFunction(() => Boolean(window.__TAURI_INTERNALS__?.invoke), { timeout: 15_000 });
  const initialCloseSettings = page.getByRole('button', { name: 'Fechar configurações' });
  if (await initialCloseSettings.isVisible()) await initialCloseSettings.click();
  await page.locator('.topbar__project').click();
  await page.locator('.desktop-shell--project-mode.desktop-shell--project').waitFor({ timeout: 10_000 });
  const nativeContext = await page.evaluate(() => ({
    tauriIpc: Boolean(window.__TAURI_INTERNALS__?.invoke),
    webPreview: document.body.innerText.includes('Prévia web'),
    projectPath: document.querySelector('.topbar__project')?.getAttribute('title') ?? null,
    projectMode: document.querySelector('.desktop-shell')?.classList.contains('desktop-shell--project-mode') ?? false,
  }));
  if (!nativeContext.tauriIpc || nativeContext.webPreview || !nativeContext.projectMode) throw new Error('A captura inicial não está no contexto de projeto da WebView Tauri nativa.');
  const clientErrors = [];
  page.on('pageerror', (error) => clientErrors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error') clientErrors.push(message.text()); });

  const sections = [
    ['chat', 'Chat'],
    ['project', 'Projeto'],
    ['sessions', 'Sessões'],
    ['assets', 'Assets'],
    ['models3d', 'Modelos 3D'],
    ['mirror', 'Espelho Vivo'],
    ['settings', 'Configurações'],
  ];
  const mainNavigation = page.getByRole('navigation', { name: 'Navegação principal' });
  for (const [id, label] of sections) {
    await mainNavigation.getByRole('button', { name: label, exact: true }).click();
    await page.locator(`.desktop-shell--${id}`).waitFor({ state: 'attached', timeout: 10_000 });
    if (id === 'mirror') {
      await page.waitForFunction(() => !document.querySelector('.mirror-workspace__portrait strong')?.textContent?.includes('Carregando'), null, { timeout: 20_000 });
    } else {
      await page.waitForTimeout(400);
    }
    const layout = await page.evaluate(() => ({
      visual: getComputedStyle(document.querySelector('.visual-column')).display,
      context: getComputedStyle(document.querySelector('.context-column')).display,
    }));
    if (id === 'chat' && (layout.visual !== 'none' || layout.context === 'none')) {
      throw new Error(`Layout do Chat de projeto incorreto: ${JSON.stringify(layout)}`);
    }
    if (id !== 'chat' && layout.visual !== 'none') throw new Error(`A coluna visual deveria estar oculta em ${label}.`);
    const destination = join(outputDirectory, `normandy-${id}.png`);
    await page.screenshot({ path: destination, animations: 'disabled' });
    console.log(`${label}: ${destination}`);
  }

  const closeSettings = page.getByRole('button', { name: 'Fechar configurações' });
  if (await closeSettings.isVisible()) await closeSettings.click();
  await mainNavigation.getByRole('button', { name: 'Espelho Vivo', exact: true }).click();
  await page.locator('.desktop-shell--mirror').waitFor();
  await page.locator('.dialog-backdrop').waitFor({ state: 'detached', timeout: 10_000 });
  await mainNavigation.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.locator('.desktop-shell--chat.desktop-shell--personal').waitFor();
  const personalChatLayout = await page.evaluate(() => {
    const workspace = document.querySelector('.workspace');
    const visual = document.querySelector('.visual-column');
    const conversation = document.querySelector('.conversation-column');
    const context = document.querySelector('.context-column');
    if (!workspace || !visual || !conversation || !context) throw new Error('Colunas do workspace não encontradas.');
    return {
      visualDisplay: getComputedStyle(visual).display,
      contextDisplay: getComputedStyle(context).display,
      visualShare: Math.round((visual.getBoundingClientRect().width / workspace.getBoundingClientRect().width) * 100),
    };
  });
  if (personalChatLayout.visualDisplay === 'none' || personalChatLayout.contextDisplay !== 'none') {
    throw new Error(`Layout da Conversa livre incorreto: ${JSON.stringify(personalChatLayout)}`);
  }
  if (personalChatLayout.visualShare < 35 || personalChatLayout.visualShare > 45) {
    throw new Error(`A coluna visual deveria ocupar aproximadamente 40% no modo livre: ${JSON.stringify(personalChatLayout)}`);
  }
  await page.screenshot({ path: join(outputDirectory, 'normandy-chat-personal.png'), animations: 'disabled' });
  const desktopViewport = await page.evaluate(() => ({ width: innerWidth, height: innerHeight }));
  await page.setViewportSize({ width: 760, height: 900 });
  const narrowPersonalLayout = await page.evaluate(() => {
    const visual = document.querySelector('.assistant-card');
    const conversation = document.querySelector('.chat');
    const context = document.querySelector('.context-column');
    if (!visual || !conversation || !context) throw new Error('Colunas do workspace não encontradas no viewport estreito.');
    return {
      portraitDisplay: getComputedStyle(visual).display,
      contextDisplay: getComputedStyle(context).display,
      visualY: visual.getBoundingClientRect().y,
      conversationY: conversation.getBoundingClientRect().y,
    };
  });
  if (narrowPersonalLayout.portraitDisplay === 'none' || narrowPersonalLayout.contextDisplay !== 'none' || narrowPersonalLayout.conversationY <= narrowPersonalLayout.visualY) {
    throw new Error(`Layout responsivo da Conversa livre incorreto: ${JSON.stringify(narrowPersonalLayout)}`);
  }
  await page.screenshot({ path: join(outputDirectory, 'normandy-chat-personal-narrow.png'), animations: 'disabled' });
  await page.locator('.main-navigation__item').nth(1).dispatchEvent('click');
  await page.locator('.desktop-shell--project-mode.desktop-shell--project').waitFor();
  const narrowProjectLayout = await page.evaluate(() => {
    const workspace = document.querySelector('.workspace');
    const visual = document.querySelector('.visual-column');
    const projectPanel = document.querySelector('.context-column > .project-panel');
    if (!workspace || !visual || !projectPanel) throw new Error('Colunas do workspace não encontradas na área Projeto.');
    return {
      visualDisplay: getComputedStyle(visual).display,
      contextY: projectPanel.getBoundingClientRect().y,
      workspaceY: workspace.getBoundingClientRect().y,
    };
  });
  if (narrowProjectLayout.visualDisplay !== 'none' || narrowProjectLayout.contextY - narrowProjectLayout.workspaceY > 100) {
    throw new Error(`Layout responsivo de Projeto deixou espaço vazio: ${JSON.stringify(narrowProjectLayout)}`);
  }
  await page.screenshot({ path: join(outputDirectory, 'normandy-project-narrow.png'), animations: 'disabled' });
  await page.setViewportSize(desktopViewport);
  await mainNavigation.getByRole('button', { name: 'Espelho Vivo', exact: true }).click();
  await page.locator('.desktop-shell--mirror').waitFor();
  await mainNavigation.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.locator('.desktop-shell--chat.desktop-shell--personal').waitFor();
  console.log(JSON.stringify({ nativeContext, personalChatLayout, narrowPersonalLayout, narrowProjectLayout, clientErrors }));
  if (clientErrors.length) throw new Error(`Erros de console na WebView: ${clientErrors.join(' | ')}`);
} finally {
  await browser.close();
}
