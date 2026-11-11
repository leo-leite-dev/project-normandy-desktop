import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'normandy-visual-preview-web-'));
const project = path.join(root, 'staging-functional');
const brokenProject = path.join(root, 'staging-vite-error');
const output = path.join(root, 'actual-page.png');
const script = path.join(path.dirname(fileURLToPath(import.meta.url)), 'capture-visual-preview.mjs');
await fs.mkdir(project);
await fs.mkdir(path.join(brokenProject, 'src'), { recursive: true });
await fs.writeFile(path.join(project, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Prévia de teste local</title><style>body{margin:0;background:#061a2b;color:#61e3ff;font:48px Segoe UI,sans-serif;padding:80px}main{border:3px solid #61e3ff;padding:45px;border-radius:24px}</style></head><body><main><h1>Versão aprovada</h1><p>Conteúdo servido pelo staging isolado.</p></main></body></html>');
await fs.writeFile(path.join(brokenProject, 'package.json'), JSON.stringify({ private: true, scripts: { dev: 'vite' } }));
await fs.writeFile(path.join(brokenProject, 'index.html'), '<!doctype html><html><head><meta charset="utf-8"><title>Fixture Vite</title></head><body><div id="app"></div><script type="module" src="/src/main.ts"></script></body></html>');
await fs.writeFile(path.join(brokenProject, 'src', 'main.ts'), "import './missing-component.ts'; document.querySelector('#app').textContent = 'A página compilou';");

async function capture(projectPath, destination, route = '/') {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--project', projectPath, '--route', route, '--output', destination], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stderr: stderr.trim() }));
  });
}

async function captureExistingServer(baseUrl, route, destination) {
  return await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, '--url', baseUrl, '--route', route, '--output', destination], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('exit', (code) => resolve({ code, stderr: stderr.trim() }));
  });
}

try {
  const good = await capture(project, output, '/dashboard/settings');
  assert.equal(good.code, 0, `página funcional falhou: ${good.stderr}`);
  const png = await fs.readFile(output);
  assert.deepEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
  assert.ok(png.length > 1_000, `screenshot real muito pequena (${png.length} bytes)`);
  assert.ok(png.readUInt32BE(16) >= 1440, 'viewport não está presente na captura');
  assert.ok(png.readUInt32BE(20) >= 900, 'altura da página não está presente na captura');
  const server = http.createServer((request, response) => {
    if (request.url.startsWith('/dashboard/private')) {
      response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
      response.end('<!doctype html><title>Autenticação</title><form><input type="password" aria-label="Senha"></form>');
      return;
    }
    if (!request.url.startsWith('/dashboard/settings')) { response.writeHead(404); response.end('route not found'); return; }
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Rota dinâmica</title><main>Conteúdo da rota /dashboard/settings</main>');
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  let liveRoute;
  let concreteUrlRoute;
  let aliasOriginRoute;
  let wrongPortRoute;
  let missingRoute;
  let authRequired;
  try {
    liveRoute = await captureExistingServer(`http://127.0.0.1:${address.port}/`, '/dashboard/settings', path.join(root, 'existing-server.png'));
    concreteUrlRoute = await captureExistingServer(`http://127.0.0.1:${address.port}/`, `http://127.0.0.1:${address.port}/dashboard/settings?account=42`, path.join(root, 'concrete-url.png'));
    aliasOriginRoute = await captureExistingServer(`http://127.0.0.1:${address.port}/`, `http://localhost:${address.port}/dashboard/settings`, path.join(root, 'alias-origin-url.png'));
    wrongPortRoute = await captureExistingServer(`http://127.0.0.1:${address.port}/`, `http://localhost:${address.port + 1}/dashboard/settings`, path.join(root, 'wrong-port-url.png'));
    missingRoute = await captureExistingServer(`http://127.0.0.1:${address.port}/`, '/dashboard/missing', path.join(root, 'must-not-capture-404.png'));
    authRequired = await captureExistingServer(`http://127.0.0.1:${address.port}/`, '/dashboard/private', path.join(root, 'must-not-capture-login.png'));
  }
  finally { await new Promise((resolve) => server.close(resolve)); }
  assert.equal(liveRoute.code, 0, `servidor localhost existente falhou na rota dinâmica: ${liveRoute.stderr}`);
  assert.equal(concreteUrlRoute.code, 0, `URL concreta localhost foi rejeitada: ${concreteUrlRoute.stderr}`);
  assert.ok((await fs.stat(path.join(root, 'concrete-url.png'))).size > 1_000, 'URL concreta não produziu screenshot real');
  assert.equal(aliasOriginRoute.code, 0, `alias localhost da mesma porta foi rejeitado: ${aliasOriginRoute.stderr}`);
  assert.ok((await fs.stat(path.join(root, 'alias-origin-url.png'))).size > 1_000, 'alias localhost não produziu screenshot real');
  assert.notEqual(wrongPortRoute.code, 0, 'a URL concreta não pode trocar para outra porta localhost');
  assert.match(wrongPortRoute.stderr, /mesma porta localhost/, `porta divergente sem diagnóstico: ${wrongPortRoute.stderr}`);
  assert.notEqual(missingRoute.code, 0, 'capturador não pode aceitar uma rota HTTP 404');
  assert.match(missingRoute.stderr, /HTTP 404/, `a rota ausente deve reportar HTTP 404: ${missingRoute.stderr}`);
  await assert.rejects(fs.access(path.join(root, 'must-not-capture-404.png')));
  assert.ok((await fs.stat(path.join(root, 'existing-server.png'))).size > 1_000, 'servidor existente não produziu screenshot real');
  assert.notEqual(authRequired.code, 0, 'capturador não pode aprovar uma tela de autenticação como screenshot da página final');
  assert.match(authRequired.stderr, /AUTH_REQUIRED|autenticação/i, `a captura deve identificar autenticação necessária: ${authRequired.stderr}`);
  await assert.rejects(fs.access(path.join(root, 'must-not-capture-login.png')));
  const broken = await capture(brokenProject, path.join(root, 'must-not-exist.png'));
  assert.notEqual(broken.code, 0, 'capturador não pode aprovar a página com erro de compilação Vite');
  assert.match(broken.stderr, /Falha ao carregar|HTTP 404|HTTP 500|404|Erro JavaScript|vite-error-overlay|compiler|import|MIME type/i, `diagnóstico concreto de renderização ausente: ${broken.stderr}`);
  await assert.rejects(fs.access(path.join(root, 'must-not-exist.png')));
  console.log(`Screenshot real validada: ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}, ${png.length} bytes. Página com erro Vite bloqueada: ${broken.stderr.slice(0, 240)}`);
} finally {
  await fs.rm(root, { recursive: true, force: true });
}
