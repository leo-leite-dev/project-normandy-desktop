import { randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

export async function findFreeLoopbackPort(excludedPorts = []) {
  const excluded = new Set(excludedPorts);
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const port = await new Promise((resolvePort, reject) => {
      const server = createServer();
      server.once('error', reject);
      server.listen({ host: '127.0.0.1', port: 0, exclusive: true }, () => {
        const address = server.address();
        if (!address || typeof address === 'string') {
          server.close(() => reject(new Error('Não foi possível reservar uma porta loopback.')));
          return;
        }
        server.close((error) => error ? reject(error) : resolvePort(address.port));
      });
    });
    if (!excluded.has(port)) return port;
  }
  throw new Error('Não foi possível reservar portas loopback distintas para a validação isolada.');
}

export function createMirrorValidationPlan({ runId, vitePort, webviewDebugPort, tempRoot = tmpdir() }) {
  if (!/^[a-z0-9]+$/.test(runId)
    || !Number.isInteger(vitePort) || vitePort < 1 || vitePort > 65_535
    || !Number.isInteger(webviewDebugPort) || webviewDebugPort < 1 || webviewDebugPort > 65_535
    || vitePort === webviewDebugPort) {
    throw new Error('O identificador e as portas da validação isolada são inválidos.');
  }

  const storageRoot = join(tempRoot, 'normandy-mirror-validation', runId);
  const identifier = `com.normandy.desktop.dev.mirrorvalidation${runId}`;
  const devUrl = `http://127.0.0.1:${vitePort}`;
  const beforeDevCommand = `npm run dev -- --host 127.0.0.1 --port ${vitePort} --strictPort`;

  return {
    identifier,
    vitePort,
    webviewDebugPort,
    devUrl,
    webviewDataDir: join(storageRoot, 'webview'),
    cargoTargetDir: join(storageRoot, 'cargo-target'),
    tauriConfig: {
      $schema: 'https://schema.tauri.app/config/2',
      identifier,
      build: { beforeDevCommand, devUrl },
    },
  };
}

export function createMirrorValidationEnvironment(baseEnvironment, plan) {
  const environment = { ...baseEnvironment };
  delete environment.TAURI_CONFIG;
  delete environment.TAURI_CLI_PORT;
  delete environment.TAURI_DEV_HOST;
  delete environment.TAURI_DEV_PORT;
  delete environment.TAURI_DEV_URL;
  for (const key of [
    'OPENCODE_CONFIG', 'OPENCODE_CONFIG_CONTENT', 'OPENCODE_CONFIG_DIR', 'OPENCODE_DATA_DIR', 'OPENCODE_HOME',
    'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'AZURE_OPENAI_API_KEY', 'NVIDIA_API_KEY', 'GOOGLE_API_KEY',
    'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'MISTRAL_API_KEY', 'DEEPSEEK_API_KEY', 'XAI_API_KEY',
    'COHERE_API_KEY', 'GROQ_API_KEY', 'CEREBRAS_API_KEY', 'FIREWORKS_API_KEY', 'TOGETHER_API_KEY',
    'PERPLEXITY_API_KEY', 'REPLICATE_API_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN',
    'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
  ]) delete environment[key];
  environment.CARGO_TARGET_DIR = plan.cargoTargetDir;
  environment.WEBVIEW2_USER_DATA_FOLDER = plan.webviewDataDir;
  environment.WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS =
    `--remote-debugging-port=${plan.webviewDebugPort} --remote-allow-origins=*`;
  return environment;
}

async function run() {
  const runId = `${Date.now().toString(36)}${randomBytes(6).toString('hex')}`;
  const vitePort = await findFreeLoopbackPort();
  const webviewDebugPort = await findFreeLoopbackPort([vitePort]);
  const plan = createMirrorValidationPlan({ runId, vitePort, webviewDebugPort });

  if (process.argv.includes('--dry-run')) {
    console.log(JSON.stringify({
      identifier: plan.identifier,
      devUrl: plan.devUrl,
      webviewDebugPort: plan.webviewDebugPort,
      cargoTargetDir: plan.cargoTargetDir,
      config: plan.tauriConfig,
    }, null, 2));
    return;
  }

  const tauriCli = resolve(repositoryRoot, 'node_modules', '@tauri-apps', 'cli', 'tauri.js');
  if (!existsSync(tauriCli)) {
    throw new Error('O CLI Tauri local não está instalado; nenhuma validação foi iniciada.');
  }
  await mkdir(plan.webviewDataDir, { recursive: true });
  console.log(`Validação Espelho isolada: ${plan.identifier} · Vite ${plan.vitePort} · WebView2 CDP ${plan.webviewDebugPort}`);
  console.log('Nenhum perfil, histórico, credencial ou configuração de outra worktree será copiado.');

  const child = spawn(process.execPath, [tauriCli, 'dev', '--config', JSON.stringify(plan.tauriConfig)], {
    cwd: repositoryRoot,
    env: createMirrorValidationEnvironment(process.env, plan),
    stdio: 'inherit',
    windowsHide: false,
  });
  const forwardSignal = (signal) => child.kill(signal);
  process.on('SIGINT', forwardSignal);
  process.on('SIGTERM', forwardSignal);
  child.once('error', (error) => {
    console.error(`Não foi possível iniciar a janela Tauri DEV isolada: ${error.message}`);
    process.exitCode = 1;
  });
  child.once('close', async (code, signal) => {
    process.off('SIGINT', forwardSignal);
    process.off('SIGTERM', forwardSignal);
    await rm(dirname(plan.cargoTargetDir), { recursive: true, force: true });
    process.exitCode = code ?? (signal ? 1 : 0);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  run().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
