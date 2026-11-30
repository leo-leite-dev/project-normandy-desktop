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

if (!configPath.startsWith(`${projectRoot}${path.sep}`)
  || !Number.isInteger(vitePort) || vitePort < 1 || vitePort > 65_535
  || !Number.isInteger(cdpPort) || cdpPort < 1 || cdpPort > 65_535
  || vitePort === cdpPort
  || !targetDirectory.startsWith(targetRoot)) {
  throw new Error('A configuração ou as portas da instância Tauri QA são inválidas.');
}

function assertPortAvailable(port) {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', () => reject(new Error(`A porta QA ${port} já está em uso; nenhuma instância foi iniciada.`)));
    server.listen(port, '127.0.0.1', () => {
      server.close((error) => error ? reject(error) : resolve());
    });
  });
}

async function main() {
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
  const child = spawn(process.execPath, [tauriCli, 'dev', '--config', relativeConfigPath], {
    cwd: projectRoot,
    env,
    stdio: 'inherit',
  });
  const forwardSignal = (signal) => child.kill(signal);
  process.once('SIGINT', forwardSignal);
  process.once('SIGTERM', forwardSignal);
  child.once('error', (error) => {
    console.error(`Não foi possível iniciar a Normandy QA isolada: ${error.message}`);
    process.exitCode = 1;
  });
  child.once('exit', (code, signal) => {
    process.removeListener('SIGINT', forwardSignal);
    process.removeListener('SIGTERM', forwardSignal);
    process.exitCode = signal ? 1 : code ?? 1;
  });
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
