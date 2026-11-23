import fs from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { chromium } from 'playwright';

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

async function linkPreviewDependencies(project, dependencies, packageDirectory) {
  const stagingRoot = await fs.realpath(project);
  const sourceRoot = await fs.realpath(dependencies);
  const packagePath = await fs.realpath(packageDirectory);
  const relative = path.relative(stagingRoot, packagePath);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw new Error('O diretório do package.json saiu do staging isolado.');
  let stagingDirectory = path.join(stagingRoot, relative);
  let sourceDirectory = path.join(sourceRoot, relative);
  while (true) {
    const sourceModules = path.join(sourceDirectory, 'node_modules');
    try {
      const sourceMetadata = await fs.lstat(sourceModules);
      if (sourceMetadata.isSymbolicLink() || !sourceMetadata.isDirectory()) throw new Error('node_modules da origem não é um diretório regular seguro.');
      const targetModules = path.join(stagingDirectory, 'node_modules');
      try {
        const targetMetadata = await fs.lstat(targetModules);
        if (!targetMetadata.isSymbolicLink() || await fs.realpath(targetModules) !== await fs.realpath(sourceModules)) {
          throw new Error('O staging já contém um node_modules que não é o vínculo temporário esperado.');
        }
      } catch (error) {
        if (error?.code !== 'ENOENT') throw error;
        await fs.symlink(sourceModules, targetModules, process.platform === 'win32' ? 'junction' : 'dir');
      }
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (stagingDirectory === stagingRoot) break;
    const nextStaging = path.dirname(stagingDirectory);
    const nextSource = path.dirname(sourceDirectory);
    if (nextStaging === stagingDirectory || nextSource === sourceDirectory
      || !nextStaging.startsWith(`${stagingRoot}${path.sep}`) && nextStaging !== stagingRoot
      || !nextSource.startsWith(`${sourceRoot}${path.sep}`) && nextSource !== sourceRoot) break;
    stagingDirectory = nextStaging;
    sourceDirectory = nextSource;
  }
}

async function freePort() {
  return await new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

async function waitForUrl(url, timeoutMs, childError) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (childError()) throw new Error(childError());
    try {
      await new Promise((resolve, reject) => {
        const request = http.get(url, (response) => { response.resume(); response.statusCode && response.statusCode < 500 ? resolve() : reject(new Error('server')); });
        request.setTimeout(1500, () => { request.destroy(); reject(new Error('timeout')); });
        request.on('error', reject);
      });
      return;
    } catch { await new Promise((resolve) => setTimeout(resolve, 250)); }
  }
  throw new Error('servidor web não iniciou dentro do prazo');
}

async function launchBrowser(interactive = false) {
  try {
    return await chromium.launch({ headless: !interactive });
  } catch (primaryError) {
    if (process.platform !== 'win32') throw primaryError;
    try {
      return await chromium.launch({ headless: !interactive, channel: 'msedge' });
    } catch (edgeError) {
      throw new Error(`Playwright não encontrou Chromium nem Microsoft Edge. Chromium: ${primaryError instanceof Error ? primaryError.message : String(primaryError)}; Edge: ${edgeError instanceof Error ? edgeError.message : String(edgeError)}`);
    }
  }
}

function localTargetUrl(baseValue, routeValue) {
  const base = new URL(baseValue);
  if (!['http:', 'https:'].includes(base.protocol)
    || !['localhost', '127.0.0.1', '[::1]'].includes(base.hostname.toLowerCase())
    || base.username || base.password || base.search || base.hash) {
    throw new Error('A captura só aceita um servidor HTTP/HTTPS loopback sem credenciais, query ou fragmento.');
  }
  let target;
  if (routeValue && /^https?:\/\//i.test(routeValue)) {
    const concrete = new URL(routeValue);
    const basePort = base.port || (base.protocol === 'https:' ? '443' : '80');
    const concretePort = concrete.port || (concrete.protocol === 'https:' ? '443' : '80');
    if (concrete.protocol !== base.protocol || !isLoopbackHost(concrete.hostname)
      || concretePort !== basePort || concrete.username || concrete.password || concrete.hash) {
      throw new Error('A URL concreta da screenshot precisa usar o mesmo protocolo e a mesma porta localhost, sem credenciais ou fragmento.');
    }
    target = localRouteUrl(base, `${concrete.pathname}${concrete.search}`);
    target.host = base.host;
  } else {
    target = localRouteUrl(base, routeValue || base.pathname || '/');
  }
  if (target.origin !== base.origin) throw new Error('A rota da screenshot tentou sair do servidor localhost validado.');
  return target;
}

function localRouteUrl(base, route) {
  const [pathname, ...query] = route.split('?');
  if (!route.startsWith('/') || route.startsWith('//') || route.includes('\\') || /[\u0000-\u001f\u007f#]/.test(route) || route.length > 2_048
    || pathname.toLowerCase().includes('%2e') || pathname.toLowerCase().includes('%2f') || pathname.toLowerCase().includes('%5c')
    || pathname.split('/').some((segment) => segment === '.' || segment === '..')
    || query.join('?').length > 1_500) {
    throw new Error('A rota da screenshot precisa ser um caminho localhost válido, sem traversal ou fragmento.');
  }
  return new URL(route, base);
}

function isLoopbackHost(hostname) {
  const normalized = hostname.toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '[::1]' || normalized === '::1';
}

async function installInteractiveCapturePrompt(page) {
  await page.evaluate(() => {
    if (document.querySelector('[data-normandy-capture-prompt]')) return;
    const panel = document.createElement('aside');
    panel.dataset['normandyCapturePrompt'] = 'true';
    panel.style.cssText = 'position:fixed;z-index:2147483647;top:12px;right:12px;max-width:340px;padding:12px;border:1px solid #41c6ea;border-radius:8px;background:#071522;color:#e4f5ff;font:13px Segoe UI, sans-serif;box-shadow:0 8px 28px #000a';
    const text = document.createElement('p');
    text.textContent = 'Entre pela tela normal do projeto, navegue até a rota desejada e confirme a captura. A Normandy não lê nem persiste suas credenciais.';
    text.style.cssText = 'margin:0 0 8px;line-height:1.4';
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = 'Capturar esta página';
    button.style.cssText = 'padding:7px 10px;border:1px solid #41c6ea;border-radius:5px;background:#0e3650;color:#e4f5ff;cursor:pointer';
    button.addEventListener('click', () => { window['__normandyCaptureConfirmed'] = true; button.textContent = 'Captura em andamento…'; button.disabled = true; });
    panel.append(text, button);
    document.body.append(panel);
  });
}

async function main() {
  const project = argument('--project');
  const baseUrl = argument('--url');
  const route = argument('--route');
  const dependencies = argument('--dependencies');
  const packageDirectory = argument('--package-directory');
  const interactive = process.argv.includes('--interactive');
  const openRpGuestName = argument('--openrp-guest-name');
  const output = argument('--output');
  const width = Number(argument('--width') ?? 1440);
  const height = Number(argument('--height') ?? 900);
  const settleMs = Number(argument('--settle-ms') ?? 350);
  const openRpGrandCasinoFacade = process.argv.includes('--openrp-grand-casino-facade');
  if (!Number.isSafeInteger(width) || width < 320 || width > 3840
    || !Number.isSafeInteger(height) || height < 240 || height > 2160
    || !Number.isSafeInteger(settleMs) || settleMs < 0 || settleMs > 15_000) {
    throw new Error('As dimensões ou o tempo de estabilização da captura estão fora dos limites permitidos.');
  }
  const domOutput = argument('--dom-output');
  const domOnly = process.argv.includes('--dom-only');
  if (process.argv.includes('--link-dependencies')) {
    if (!project || !dependencies || !packageDirectory) throw new Error('staging, dependências ou package.json ausentes');
    await linkPreviewDependencies(project, dependencies, packageDirectory);
    return;
  }
  if ((!project && !baseUrl) || (!output && !domOutput) || (domOnly && !domOutput)) throw new Error('projeto/URL ou saída de captura/snapshot ausente');
  const target = baseUrl ? localTargetUrl(baseUrl, route) : null;
  if (openRpGuestName !== undefined) {
    if (!target || target.origin !== 'http://127.0.0.1:8787' || target.pathname !== '/' || target.search
      || !/^[A-Za-z0-9][A-Za-z0-9_.-]{1,23}$/.test(openRpGuestName) || interactive) {
      throw new Error('A entrada Guest só pode ser solicitada explicitamente para OpenRP em http://127.0.0.1:8787/ com um nome válido.');
    }
  }
  if (openRpGrandCasinoFacade && openRpGuestName === undefined) {
    throw new Error('A navegação até a fachada do Grand Casino exige a entrada Guest explícita do OpenRP.');
  }
  let closeStatic;
  try {
    let targetUrl;
    if (target) {
      targetUrl = target.toString();
    } else {
      const port = await freePort();
      const root = path.resolve(project);
      const canonicalRoot = await fs.realpath(root);
      const server = http.createServer(async (request, response) => {
        let relative;
        try { relative = decodeURIComponent((request.url ?? '/').split('?')[0]).replace(/^\/+/, '') || 'index.html'; }
        catch { response.writeHead(400); response.end(); return; }
        const file = path.resolve(canonicalRoot, relative);
        if (!file.startsWith(`${canonicalRoot}${path.sep}`) && file !== canonicalRoot) { response.writeHead(403); response.end(); return; }
        try {
          let resolvedFile = file;
          let bytes;
          try { bytes = await fs.readFile(resolvedFile); }
          catch (error) {
            if (error?.code !== 'ENOENT' || path.extname(relative)) throw error;
            resolvedFile = path.join(canonicalRoot, 'index.html');
            bytes = await fs.readFile(resolvedFile);
          }
          const extension = path.extname(resolvedFile).toLowerCase();
          const contentType = ({ '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.jsx': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.ts': 'text/javascript; charset=utf-8', '.tsx': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp' })[extension] ?? 'application/octet-stream';
          response.writeHead(200, { 'content-type': contentType });
          response.end(bytes);
        } catch { response.writeHead(404); response.end(); }
      });
      await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
      closeStatic = () => server.close();
      targetUrl = localRouteUrl(new URL(`http://127.0.0.1:${port}/`), route || '/').toString();
    }
    if (!target) await waitForUrl(targetUrl, 10_000, () => null);
    const browser = await launchBrowser(interactive);
    try {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      const renderErrors = [];
      const failedLocalAssets = [];
      let blockedExternalRequests = 0;
      if (domOnly) {
        const selectedOrigin = new URL(targetUrl).origin;
        await page.route('**/*', async (routeRequest) => {
          let requestOrigin = '';
          try { requestOrigin = new URL(routeRequest.request().url()).origin; } catch { /* block malformed/opaque request URLs */ }
          if (requestOrigin === selectedOrigin) await routeRequest.continue();
          else {
            blockedExternalRequests += 1;
            await routeRequest.abort('blockedbyclient').catch(() => undefined);
          }
        });
      }
      page.on('pageerror', (error) => renderErrors.push(`Erro JavaScript: ${error.message}`));
      page.on('framenavigated', (frame) => {
        if (interactive && frame === page.mainFrame()) {
          renderErrors.length = 0;
          failedLocalAssets.length = 0;
        }
      });
      page.on('console', (message) => {
        if (message.type() === 'error') {
          const sourceUrl = message.location().url;
          if (!sourceUrl || !new URL(sourceUrl).pathname.endsWith('/favicon.ico')) renderErrors.push(`Console: ${message.text()}`);
        }
      });
      page.on('requestfailed', (request) => {
        const resource = new URL(request.url());
        if (isLoopbackHost(resource.hostname) && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType())) {
          failedLocalAssets.push(`${request.resourceType()} ${resource.pathname}: ${request.failure()?.errorText ?? 'falha de rede'}`);
        }
      });
      page.on('response', (response) => {
        const request = response.request();
        const resource = new URL(response.url());
        if (isLoopbackHost(resource.hostname) && response.status() >= 400
          && !(interactive && request.resourceType() === 'document' && [401, 403].includes(response.status()))
          && ['document', 'script', 'stylesheet', 'image', 'font'].includes(request.resourceType())
          && !resource.pathname.endsWith('favicon.ico')) {
          failedLocalAssets.push(`${request.resourceType()} ${resource.pathname}: HTTP ${response.status()}`);
        }
      });
      const response = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: 45_000 });
      if (!response || (!response.ok() && !(interactive && [401, 403].includes(response.status())))) {
        if ([401, 403].includes(response?.status() ?? 0)) throw new Error(`AUTH_REQUIRED: o localhost respondeu HTTP ${response?.status()} para ${new URL(targetUrl).pathname}.`);
        throw new Error(`A rota ${new URL(targetUrl).pathname} respondeu HTTP ${response?.status() ?? 'sem resposta'}.`);
      }
      if (openRpGuestName !== undefined) {
        await page.locator('[data-action="entry-guest"]').click({ timeout: 10_000 });
        await page.locator('#player-name').fill(openRpGuestName);
        if (await page.locator('#password-row').isVisible()) {
          throw new Error('OpenRP solicita a senha do servidor; a entrada Guest foi interrompida sem preencher credenciais.');
        }
        await page.locator('#join-button').click();
        try {
          await page.waitForFunction(() => {
            const entry = document.querySelector('#entry');
            const hud = document.querySelector('#hud');
            const canvas = document.querySelector('canvas');
            return entry instanceof HTMLElement && entry.hidden
              && hud instanceof HTMLElement && !hud.hidden
              && canvas instanceof HTMLCanvasElement && canvas.width > 0 && canvas.height > 0;
          }, undefined, { timeout: 60_000 });
        } catch {
          const status = await page.locator('#join-status').textContent().catch(() => '');
          throw new Error(`OpenRP não confirmou a entrada Guest no mundo. ${status?.trim() ?? ''}`);
        }
        await page.waitForTimeout(2_000);
        await page.locator('[data-action="resume"]').click({ timeout: 10_000 });
        await page.locator('#overlay').waitFor({ state: 'hidden', timeout: 10_000 });
        await page.keyboard.down('Shift');
        await page.keyboard.down('s');
        await page.waitForTimeout(5_500);
        await page.keyboard.up('s');
        await page.keyboard.down('d');
        await page.waitForTimeout(10_000);
        await page.keyboard.up('d');
        await page.keyboard.down('s');
        await page.waitForTimeout(4_000);
        await page.keyboard.up('s');
        await page.keyboard.up('Shift');
        await page.mouse.move(700, Math.floor(height / 2));
        await page.mouse.move(-870, Math.floor(height / 2));
        if (openRpGrandCasinoFacade) {
          await page.keyboard.down('Shift');
          await page.keyboard.down('a');
          await page.waitForTimeout(3_000);
          await page.keyboard.up('a');
          await page.keyboard.down('s');
          await page.waitForTimeout(5_500);
          await page.keyboard.up('s');
          await page.keyboard.down('d');
          await page.waitForTimeout(3_000);
          await page.keyboard.up('d');
          await page.keyboard.up('Shift');
          await page.mouse.move(-690, Math.floor(height / 2));
        }
        await page.waitForTimeout(1_500);
      }
      if (!interactive && new URL(page.url()).origin !== new URL(targetUrl).origin) {
        throw new Error(`AUTH_REQUIRED: a rota ${new URL(targetUrl).pathname} redirecionou para outra origem; a screenshot foi cancelada.`);
      }
      if (interactive) page.on('domcontentloaded', () => { void installInteractiveCapturePrompt(page).catch(() => undefined); });
      await page.waitForLoadState('networkidle', { timeout: 8_000 }).catch(() => undefined);
      if (await page.locator('canvas').count() > 0) {
        await page.waitForFunction(() => Array.from(document.querySelectorAll('canvas')).some((canvas) => {
          const bounds = canvas.getBoundingClientRect();
          const style = getComputedStyle(canvas);
          return canvas.width > 0 && canvas.height > 0 && bounds.width > 0 && bounds.height > 0
            && style.display !== 'none' && style.visibility !== 'hidden';
        }), { timeout: 10_000 }).catch(() => undefined);
      }
      await page.waitForTimeout(settleMs);
      const initialAuthState = await page.evaluate((requestedUrl) => {
        const requested = new URL(requestedUrl);
        const current = new URL(location.href);
        const authPath = /\/(?:login|signin|sign-in|auth|oauth)(?:\/|$)/i;
        const redirectedToAuth = current.pathname !== requested.pathname && authPath.test(current.pathname);
        const isVisible = (element) => {
          const style = getComputedStyle(element);
          const bounds = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && bounds.width > 0 && bounds.height > 0;
        };
        const visibleForms = Array.from(document.forms).filter(isVisible);
        const loginForm = Array.from(document.querySelectorAll('input[type="password"]')).some(isVisible);
        const unauthorizedPage = /\b(?:unauthorized|not authenticated|authentication required|acesso não autorizado|sessão expirada)\b/i.test(document.body?.innerText ?? '');
        const authForm = visibleForms.some((form) => /\b(?:sign in|log in|login|entrar|autenticar|password|senha)\b/i.test(form.innerText ?? ''));
        const authTitle = visibleForms.length > 0 && /\b(?:sign in|log in|login|authentication|autenticação|entrar)\b/i.test(document.title);
        return redirectedToAuth || loginForm || unauthorizedPage || authForm || authTitle;
      }, targetUrl);
      if (initialAuthState && !interactive) throw new Error(`AUTH_REQUIRED: a rota ${new URL(targetUrl).pathname} redirecionou para autenticação ou exibiu uma página de login. A screenshot foi cancelada para não registrar a tela de acesso.`);
      if (interactive) {
        await installInteractiveCapturePrompt(page);
        try { await page.waitForFunction(() => window['__normandyCaptureConfirmed'] === true, { timeout: 300_000 }); }
        catch { throw new Error('AUTH_REQUIRED: autenticação ou confirmação da captura não foi concluída no navegador dentro de 5 minutos.'); }
        if (new URL(page.url()).origin !== new URL(targetUrl).origin) throw new Error('AUTH_REQUIRED: após a autenticação, retorne à mesma origem localhost para capturar a página escolhida.');
        const currentPath = await page.evaluate(() => location.pathname.replace(/\/+$/, '') || '/');
        const expectedPath = new URL(targetUrl).pathname.replace(/\/+$/, '') || '/';
        if (currentPath !== expectedPath) throw new Error(`A página autenticada terminou em ${currentPath}, mas a rota solicitada era ${expectedPath}. Edite a rota de captura e tente novamente.`);
        await page.evaluate(() => document.querySelector('[data-normandy-capture-prompt]')?.remove());
      }
      const renderState = await page.evaluate(() => {
        const overlay = document.querySelector('vite-error-overlay, vite-plugin-checker');
        const bodyText = document.body?.innerText?.trim() ?? '';
        const visibleImages = Array.from(document.images).filter((image) => {
          const style = getComputedStyle(image);
          return style.display !== 'none' && style.visibility !== 'hidden' && image.getAttribute('src');
        });
        const brokenImages = visibleImages.filter((image) => !image.complete || image.naturalWidth === 0).map((image) => image.currentSrc || image.src);
        const visibleBodyChildren = Array.from(document.body?.children ?? []).filter((element) => {
          const style = getComputedStyle(element);
          const rect = element.getBoundingClientRect();
          return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
        }).length;
        const visibleCanvasCount = Array.from(document.querySelectorAll('canvas')).filter((canvas) => {
          const style = getComputedStyle(canvas);
          const bounds = canvas.getBoundingClientRect();
          return canvas.width > 0 && canvas.height > 0 && style.display !== 'none'
            && style.visibility !== 'hidden' && bounds.width > 0 && bounds.height > 0;
        }).length;
        return {
          overlay: overlay?.tagName.toLowerCase() ?? null,
          title: document.title,
          bodyText: bodyText.slice(0, 1_000),
          visibleBodyChildren,
          visibleCanvasCount,
          brokenImages,
        };
      });
      if (renderState.overlay) throw new Error(`Overlay de erro ${renderState.overlay} presente na página. ${renderState.bodyText}`);
      const visiblePasswordInput = await page.locator('input[type="password"]').evaluateAll((inputs) => inputs.some((input) => {
        const style = getComputedStyle(input);
        const bounds = input.getBoundingClientRect();
        return style.display !== 'none' && style.visibility !== 'hidden' && bounds.width > 0 && bounds.height > 0;
      }));
      if (visiblePasswordInput) throw new Error(`AUTH_REQUIRED: a rota ${new URL(targetUrl).pathname} ainda apresenta um campo de senha visível; a screenshot não foi salva.`);
      if (renderErrors.length) throw new Error(renderErrors.slice(0, 8).join('\n'));
      if (failedLocalAssets.length) throw new Error(`Falha ao carregar arquivos locais da aplicação:\n${failedLocalAssets.slice(0, 12).join('\n')}`);
      if (renderState.brokenImages.length) throw new Error(`Imagens visíveis não renderizaram:\n${renderState.brokenImages.slice(0, 8).join('\n')}`);
      if (renderState.visibleBodyChildren === 0 && renderState.visibleCanvasCount === 0) {
        throw new Error(`Página sem conteúdo visível após a inicialização. Título: ${renderState.title || '(vazio)'}`);
      }
      if (domOutput) {
        const snapshot = await page.evaluate(({ maxElements, maxIdentifierLength, externalBlocks }) => {
          const safeIdentifier = (value) => {
            const candidate = (value ?? '').trim();
            if (!candidate || candidate.length > maxIdentifierLength
              || !/^[A-Za-z_-][A-Za-z0-9_-]*$/.test(candidate)
              || /\d{8,}/.test(candidate)) return null;
            return candidate;
          };
          const viewportWidth = Math.max(1, window.innerWidth);
          const viewportHeight = Math.max(1, window.innerHeight);
          const nodes = Array.from(document.body?.querySelectorAll('*') ?? []).filter((element) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            return style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0;
          }).slice(0, maxElements);
          const nodeIndex = new Map(nodes.map((element, index) => [element, index]));
          const elements = nodes.map((element, index) => {
            const style = getComputedStyle(element);
            const rect = element.getBoundingClientRect();
            let parent = element.parentElement;
            while (parent && !nodeIndex.has(parent)) parent = parent.parentElement;
            const classes = Array.from(element.classList ?? [])
              .map((item) => safeIdentifier(item))
              .filter(Boolean)
              .slice(0, 16);
            const id = safeIdentifier(element.getAttribute('id'));
            const testId = safeIdentifier(element.getAttribute('data-testid'));
            const role = safeIdentifier(element.getAttribute('role'));
            const normalize = (value, total) => Math.max(0, Math.min(1, value / total));
            return {
              index,
              parentIndex: parent ? nodeIndex.get(parent) ?? null : null,
              tagName: element.tagName.toLowerCase(),
              id,
              classes,
              testId,
              role,
              bounds: {
                x: normalize(rect.left, viewportWidth),
                y: normalize(rect.top, viewportHeight),
                width: normalize(rect.width, viewportWidth),
                height: normalize(rect.height, viewportHeight),
              },
              computedStyle: {
                display: style.display.slice(0, 32),
                position: style.position.slice(0, 32),
                flexDirection: style.flexDirection.slice(0, 32),
                gap: style.gap.slice(0, 32),
                width: style.width.slice(0, 32),
                height: style.height.slice(0, 32),
                fontSize: style.fontSize.slice(0, 32),
                textAlign: style.textAlign.slice(0, 32),
              },
            };
          });
          return {
            schemaVersion: 1,
            origin: location.origin,
            route: location.pathname,
            viewportWidth,
            viewportHeight,
            blockedExternalRequests: externalBlocks,
            truncated: nodes.length >= maxElements,
            elements,
          };
        }, { maxElements: 1_000, maxIdentifierLength: 80, externalBlocks: blockedExternalRequests });
        const serialized = JSON.stringify(snapshot);
        if (Buffer.byteLength(serialized, 'utf8') > 1024 * 1024) throw new Error('O snapshot DOM excede o limite de 1 MiB.');
        await fs.writeFile(domOutput, serialized, { encoding: 'utf8', flag: 'wx' });
      }
      if (output && !domOnly) {
        await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
        await page.screenshot({ path: output, fullPage: !process.argv.includes('--viewport-only') });
      }
    } finally { await browser.close(); }
  } finally {
    if (closeStatic) closeStatic();
  }
}

main().catch((error) => { console.error(error instanceof Error ? error.message : String(error)); process.exitCode = 1; });
