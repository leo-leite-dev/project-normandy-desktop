import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const tauriCli = path.join(projectRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
const [requestedConfig = 'src-tauri/tauri.qa.conf.json', vitePortValue = '1450', cdpPortValue = '9341'] = process.argv.slice(2);
const configPath = path.resolve(projectRoot, requestedConfig);
const vitePort = Number(vitePortValue);
const cdpPort = Number(cdpPortValue);
const ports = [vitePort, cdpPort];
const targetDirectory = process.env.NORMANDY_TAURI_QA_TARGET_DIR
  ? path.resolve(projectRoot, process.env.NORMANDY_TAURI_QA_TARGET_DIR)
  : path.join(projectRoot, 'src-tauri', 'target', 'qa-isolated');
const targetRoot = path.join(projectRoot, 'src-tauri', 'target') + path.sep;
const VITE_STARTUP_TIMEOUT_MS = 60_000;
const PORT_PROBE_TIMEOUT_MS = 2_000;
const CHILD_SHUTDOWN_TIMEOUT_MS = 5_000;
const OUTPUT_TAIL_LIMIT = 12_000;

if (!configPath.startsWith(`${projectRoot}${path.sep}`)
  || !Number.isInteger(vitePort) || vitePort < 1 || vitePort > 65_535
  || !Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65_535
  || vitePort === cdpPort
  || !targetDirectory.startsWith(targetRoot)) {
  throw new Error('A configuração, as portas ou o target da instância Tauri QA são inválidos.');
}

let capturedOutput = '';
let child;
let childClose;

function appendOutput(chunk, destination) {
  const text = Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk);
  capturedOutput = `${capturedOutput}${text}`.slice(-OUTPUT_TAIL_LIMIT);
  destination.write(text);
}

function progress(message) {
  process.stdout.write(`[tauri-qa ${new Date().toISOString()}] ${message}\n`);
}

function childFailureDescription() {
  if (!child) return 'processo Tauri QA não foi criado';
  if (child.spawnFailure) return `falha ao iniciar Tauri CLI: ${child.spawnFailure.message}`;
  return `Tauri CLI encerrou antes do Vite ficar pronto (código=${child.exitCode ?? 'null'}, sinal=${child.signalCode ?? 'nenhum'})`;
}

function assertPortAvailable(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    const timer = setTimeout(() => {
      server.close();
      reject(new Error(`Timeout verificando a porta QA ${port}.`));
    }, PORT_PROBE_TIMEOUT_MS);
    server.once('error', () => {
      clearTimeout(timer);
      reject(new Error(`A porta QA ${port} já está em uso; nenhuma instância foi iniciada.`));
    });
    server.listen(port, '127.0.0.1', () => {
      clearTimeout(timer);
      server.close((error) => error ? reject(error) : resolve());
    });
  });
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForVite() {
  const deadline = Date.now() + VITE_STARTUP_TIMEOUT_MS;
  let lastProbe = 'sem resposta';
  progress(`aguardando Vite em http://127.0.0.1:${vitePort} (limite ${VITE_STARTUP_TIMEOUT_MS} ms)`);

  while (Date.now() < deadline) {
    if (child.spawnFailure || child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`${childFailureDescription()}; último probe Vite=${lastProbe}`);
    }

    try {
      const response = await fetch(`http://127.0.0.1:${vitePort}/`, {
        signal: AbortSignal.timeout(PORT_PROBE_TIMEOUT_MS),
      });
      const body = response.ok ? await response.text() : '';
      const isVite = response.ok && body.includes('/@vite/client');
      lastProbe = `HTTP ${response.status}; viteClient=${body.includes('/@vite/client')}`;
      if (isVite) {
        progress(`Vite pronto em ${Date.now() - child.startedAt} ms; aguardando o profiler conectar ao CDP ${cdpPort}`);
        return;
      }
    } catch (error) {
      lastProbe = error instanceof Error ? error.message : String(error);
    }
    await delay(200);
  }

  throw new Error(`Timeout aguardando Vite na porta ${vitePort}; último probe=${lastProbe}`);
}

async function stopChildAfterStartupFailure() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  progress('encerrando somente o processo Tauri CLI desta execução após falha de startup');
  child.kill('SIGTERM');
  const closed = await Promise.race([
    childClose,
    delay(CHILD_SHUTDOWN_TIMEOUT_MS).then(() => null),
  ]);
  if (closed !== null) return;

  child.kill('SIGKILL');
  await Promise.race([childClose, delay(1_000)]);
}

async function main() {
  progress(`validando portas ${ports.join(', ')}`);
  await Promise.all(ports.map(assertPortAvailable));

  const webglQaArguments = process.env.NORMANDY_TAURI_QA_WEBGL === 'swiftshader'
    ? ' --enable-webgl --ignore-gpu-blocklist --use-angle=swiftshader --enable-unsafe-swiftshader'
    : '';
  const env = {
    ...process.env,
    CARGO_TARGET_DIR: targetDirectory,
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-address=127.0.0.1 --remote-debugging-port=${cdpPort}${webglQaArguments}`,
  };
  const relativeConfigPath = path.relative(projectRoot, configPath);

  progress(`spawn Tauri CLI com config ${relativeConfigPath} e CARGO_TARGET_DIR isolado=${targetDirectory}`);
  child = spawn(process.execPath, [tauriCli, 'dev', '--config', relativeConfigPath], {
    cwd: projectRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  child.startedAt = Date.now();
  child.spawnFailure = null;
  child.stdout.on('data', (chunk) => appendOutput(chunk, process.stdout));
  child.stderr.on('data', (chunk) => appendOutput(chunk, process.stderr));
  child.once('error', (error) => { child.spawnFailure = error; });
  childClose = new Promise((resolve) => {
    child.once('close', (code, signal) => resolve({ code, signal }));
  });

  try {
    await waitForVite();
  } catch (error) {
    await stopChildAfterStartupFailure();
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${detail}${capturedOutput ? `\n--- stdout/stderr Tauri QA (cauda) ---\n${capturedOutput}` : ''}`);
  }

  const result = await childClose;
  progress(`Tauri CLI encerrou (código=${result.code ?? 'null'}, sinal=${result.signal ?? 'nenhum'})`);
  process.exitCode = result.signal ? 1 : result.code ?? 1;
}

function forwardSignal(signal) {
  if (child && child.exitCode === null && child.signalCode === null) child.kill(signal);
}

process.once('SIGINT', () => forwardSignal('SIGINT'));
process.once('SIGTERM', () => forwardSignal('SIGTERM'));

main().catch((error) => {
  process.stderr.write(`[tauri-qa ${new Date().toISOString()}] ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 1;
});
