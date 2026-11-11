import { mkdir } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { chromium } from 'playwright';

const [expectedMode, outputPath] = process.argv.slice(2);
if (!['project', 'personal', 'select-project', 'switch-personal', 'switch-project', 'inspect'].includes(expectedMode)
  || (expectedMode !== 'select-project' && expectedMode !== 'switch-personal' && expectedMode !== 'switch-project' && expectedMode !== 'inspect' && !outputPath)) {
  throw new Error('Usage: node scripts/capture-tauri-v2-review.mjs <project|personal|select-project|switch-personal|switch-project|inspect> [screenshot.png]');
}

const destination = outputPath ? resolve(outputPath) : null;
if (destination) await mkdir(dirname(destination), { recursive: true });

const browser = await chromium.connectOverCDP('http://127.0.0.1:9334');
try {
  const pages = browser.contexts().flatMap((context) => context.pages());
  const page = pages.find((candidate) => candidate.url().startsWith('http://127.0.0.1:1431/'));
  if (!page) {
    throw new Error(`WebView CDP não encontrada. Páginas disponíveis: ${pages.map((candidate) => candidate.url()).join(', ')}`);
  }
  await page.bringToFront();

  if (expectedMode === 'inspect') {
    const controls = await page.locator('button').evaluateAll((buttons) => buttons.map((button) => ({
      label: button.getAttribute('aria-label'),
      title: button.getAttribute('title'),
      text: button.innerText,
    })));
    console.log(JSON.stringify(controls));
  } else if (['select-project', 'switch-personal', 'switch-project'].includes(expectedMode)) {
    const clientErrors = [];
    page.on('pageerror', (error) => clientErrors.push(error.message));
    page.on('console', (message) => {
      if (message.type() === 'error') clientErrors.push(message.text());
    });
    const currentMode = await page.locator('.topbar__project-label').innerText();
    if (expectedMode === 'switch-personal') {
      await page.getByRole('button', { name: 'Conversa livre', exact: true }).click();
    } else if (expectedMode === 'switch-project') {
      if (currentMode === 'MODO') {
        await page.getByRole('button', { name: 'Selecionar projeto', exact: true }).click();
      }
    } else {
      const folderButton = page.locator('button[title="Selecionar pasta do projeto"]');
      if (await folderButton.count() > 0) {
        await page.evaluate(() => document.querySelector('button[title="Selecionar pasta do projeto"]')?.click());
      } else {
        await page.getByRole('button', { name: 'Selecionar projeto', exact: true }).click();
      }
    }
    await page.waitForTimeout(1500);
    console.log(JSON.stringify({ action: expectedMode, alerts: await page.getByRole('alert').allInnerTexts(), clientErrors }));
    process.exitCode = 0;
  } else {

    await page.locator('.topbar__project').waitFor({ timeout: 15_000 });
    await page.waitForTimeout(5_000);

  const [modeLabel, modeName, connectionText] = await Promise.all([
    page.locator('.topbar__project-label').innerText(),
    page.locator('.topbar__project strong').innerText(),
    page.locator('.connection').innerText(),
  ]);
  const contextPath = await page.locator('.topbar__project strong').getAttribute('title');
  const errorText = (await page.getByRole('alert').allInnerTexts()).join(' | ');
  const personal = modeLabel === 'MODO' && modeName === 'Conversa livre';
  const project = modeLabel === 'PROJETO' && modeName.length > 0;
  if (expectedMode === 'personal' && !personal) {
    throw new Error(`Modo pessoal não está ativo (rótulo=${modeLabel}, contexto=${modeName}).`);
  }
  if (expectedMode === 'project' && !project) {
    throw new Error(`Modo Projeto não está ativo (rótulo=${modeLabel}, contexto=${modeName}).`);
  }
  if (expectedMode === 'project') {
    const sandboxWorkspace = resolve('.opencode-v2.2.5/sandbox-tauri-v2/workspace').toLowerCase().replaceAll('/', '\\');
    const selectedPath = (contextPath ?? '').toLowerCase().replaceAll('/', '\\');
    if (selectedPath !== sandboxWorkspace && !selectedPath.startsWith(`${sandboxWorkspace}\\`)) {
      throw new Error(`Projeto selecionado fora do sandbox temporário: ${contextPath}`);
    }
  }
  const pageText = await page.locator('body').innerText();
  if (pageText.includes('Prévia web')) throw new Error('A janela está em prévia web, não na integração nativa.');
  const health = await page.evaluate(async ({ mode, projectPath }) => {
    const internals = window.__TAURI_INTERNALS__;
    if (!internals?.invoke) throw new Error('IPC nativo indisponível na WebView.');
    const [health, providers] = await Promise.all([
      mode === 'personal'
        ? internals.invoke('opencode_personal_health')
        : internals.invoke('opencode_auto_health', { startIfMissing: false }),
      mode === 'personal'
        ? internals.invoke('opencode_personal_provider_catalog')
        : internals.invoke('opencode_auto_provider_catalog', {
          directory: projectPath,
        }),
    ]);
    const catalog = providers?.catalog?.all;
    if (!Array.isArray(catalog)) throw new Error('Catálogo IPC OpenCode v2 inválido.');
    return {
      healthy: health.healthy,
      version: health.version,
      endpoint: health.endpoint,
      providerCount: catalog.length,
      chatModelCount: catalog.reduce((count, provider) => count + Object.keys(provider.models ?? {}).length, 0),
    };
  }, { mode: expectedMode, projectPath: contextPath });
  if (health.healthy !== true || health.version !== '2.2.5') {
    throw new Error(`Health nativo inválido para ${expectedMode}: ${JSON.stringify(health)}`);
  }
  if (new URL(health.endpoint).hostname !== '127.0.0.1') {
    throw new Error(`A instância v2 não está em loopback: ${health.endpoint}`);
  }

    await page.screenshot({ path: destination, animations: 'disabled' });
    console.log(JSON.stringify({
    mode: expectedMode,
    context: modeName,
    projectPath: expectedMode === 'project' ? contextPath : undefined,
    openCodeHealth: health.healthy,
    version: health.version,
    endpoint: health.endpoint,
    providers: health.providerCount,
    chatModels: health.chatModelCount,
      providerState: connectionText.split('\n')[0],
      providerError: errorText || null,
      screenshot: destination,
    }));
  }
} finally {
  await browser.close();
}
