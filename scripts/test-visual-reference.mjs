import fs from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const reportPath = path.resolve(root, process.argv[2] ?? 'artifacts/visual-reference-autotests.md');
const node = process.execPath;
const tauriTestIdentifier = `com.normandy.desktop.visualqatest.r${randomUUID().replaceAll('-', '')}`;
const rustTestEnvironment = {
  TAURI_CONFIG: JSON.stringify({ identifier: tauriTestIdentifier }),
  CARGO_TARGET_DIR: path.resolve(root, 'src-tauri/target/visual-reference-e2e'),
};
const cases = [
  { name: 'TypeScript typecheck', command: node, args: ['node_modules/typescript/bin/tsc', '-b', '--pretty'] },
  {
    name: 'Frontend: comparação visual, anexos e isolamento IPC',
    command: node,
    args: ['node_modules/vitest/vitest.mjs', 'run', 'src/services/project-environment.test.ts', 'src/components/ChatPanel.attachments.test.tsx', 'src/components/ProjectTabs.test.tsx', 'src/services/opencode-project-visual.test.ts'],
  },
  {
    name: 'Rust: mapas, persistência, rejeitados e replay local',
    command: 'cargo',
    args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', 'project_visual_analysis::tests::'],
    environment: rustTestEnvironment,
  },
  {
    name: 'Rust: projeto Git/Gitless e ambiente',
    command: 'cargo',
    args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', 'project_environment::tests::'],
    environment: rustTestEnvironment,
  },
  {
    name: 'Rust: inventário read-only e associações visuais ao código',
    command: 'cargo',
    args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', 'project_source_index::tests::'],
    environment: rustTestEnvironment,
  },
  {
    name: 'Rust: contexto selecionado do catálogo visual',
    command: 'cargo',
    args: ['test', '--manifest-path', 'src-tauri/Cargo.toml', 'project_registry::tests::visual_context_requires_exact_selected_project_worktree_and_session'],
    environment: rustTestEnvironment,
  },
  {
    name: 'Build DEV isolada para teste Tauri real',
    command: 'cargo',
    args: ['build', '--manifest-path', 'src-tauri/Cargo.toml'],
    environment: rustTestEnvironment,
  },
  {
    name: 'Tauri DEV: UI e IPC real (perfil temporário)',
    command: node,
    args: ['scripts/test-visual-reference-tauri.mjs'],
    environment: { NORMANDY_TAURI_TEST_IDENTIFIER: tauriTestIdentifier },
  },
];

function run({ command, args, environment }) {
  return new Promise((resolve) => {
    const started = Date.now();
    const child = spawn(command, args, {
      cwd: root,
      env: environment ? { ...process.env, ...environment } : process.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let output = '';
    let settled = false;
    const append = (chunk) => {
      output = (output + chunk.toString()).slice(-12_000);
    };
    child.stdout.on('data', append);
    child.stderr.on('data', append);
    child.once('error', (error) => {
      if (settled) return;
      settled = true;
      resolve({ exitCode: null, elapsedMs: Date.now() - started, output: `${output}\n${error.message}` });
    });
    child.once('close', (code) => {
      if (settled) return;
      settled = true;
      resolve({ exitCode: code, elapsedMs: Date.now() - started, output });
    });
  });
}

const results = [];
for (const testCase of cases) {
  process.stdout.write(`Running: ${testCase.name}\n`);
  const result = await run(testCase);
  results.push({ ...testCase, ...result });
}

for (const result of results) {
  if (result.exitCode !== 0) {
    result.status = 'failed';
    continue;
  }
  if (result.name.startsWith('Tauri DEV:')) {
    try {
      const uiResults = JSON.parse(result.output.trim().split(/\r?\n/).at(-1));
      result.status = uiResults.some(({ status }) => status === 'failed' || status === 'cleanup-blocked')
        ? 'failed'
        : uiResults.some(({ status }) => status === 'blocked') ? 'blocked' : 'passed';
      result.uiResults = uiResults;
    } catch {
      result.status = 'failed';
    }
  } else {
    result.status = 'passed';
  }
}
const rustVisualResult = results.find(({ name }) => name.startsWith('Rust: mapas'));
const controlledResponseTest = 'independent_northstar_controlled_response_parses_renders_and_persists_without_model';
const controlledResponsePassed = rustVisualResult?.output.includes(`project_visual_analysis::tests::${controlledResponseTest} ... ok`) ?? false;
if (rustVisualResult && !controlledResponsePassed) rustVisualResult.status = 'failed';
const passed = results.every(({ status }) => status !== 'failed');
const blocked = results.some(({ status }) => status === 'blocked');
const uiRun = results.find(({ uiResults }) => uiResults)?.uiResults;
const lines = [
  '# Autotestes de Referência Visual',
  '',
  `- Executado: ${new Date().toISOString()}`,
  `- Host: ${os.platform()} ${os.arch()}`,
  `- Resultado: ${passed ? (blocked ? 'PASSOU COM BLOQUEIO DE E2E' : 'PASSOU') : 'FALHOU'}`,
  '- Escopo: fixtures em raízes e perfil temporários; nenhuma chamada a modelo/inferência.',
  `- Pipeline com resposta local controlada Northstar (parser → validação → relatório derivado → persistência): ${controlledResponsePassed ? 'PASSOU' : 'FALHOU'}; nenhum modelo executado.`,
  `- Tauri/WebView: ${uiRun ? (blocked ? 'tentativa executada e bloqueada' : 'UI e IPC reais executados') : 'sem resultado de runtime'}.`,
  '- A integração real é separada dos testes de frontend com IPC mockado e dos testes Rust de unidade.',
  '',
  '| Caso | Resultado | Tempo (s) | Código |',
  '|---|---:|---:|---:|',
  ...results.map(({ name, status, elapsedMs, exitCode }) => `| ${name} | ${status === 'passed' ? 'PASSOU' : status === 'blocked' ? 'BLOQUEADO' : 'FALHOU'} | ${(elapsedMs / 1000).toFixed(1)} | ${exitCode ?? 'erro ao iniciar'} |`),
  '',
  '## Comandos e saída final',
];
for (const { name, command, args, exitCode, output } of results) {
  const tail = output.trim().split(/\r?\n/).slice(-8).join('\n');
  const environmentNote = name.startsWith('Build DEV isolada') || name.startsWith('Rust:')
    ? `\n\nUsa identifier efêmero exclusivo por execução e target isolado em src-tauri/target/visual-reference-e2e.`
    : '';
  lines.push('', `### ${name}`, '', `\`${[command, ...args].join(' ')}\` — código ${exitCode ?? 'indisponível'}.${environmentNote}`, '', '```text', tail || '(sem saída)', '```');
}
for (const result of results.filter(({ uiResults }) => uiResults)) {
  lines.push('', '## Evidência Tauri DEV', '', ...result.uiResults.map((item) => {
    const { name, screenshot, log, ...details } = item;
    return `- **${name}:** ${JSON.stringify(details)}${screenshot ? ` — captura: \`${screenshot}\`` : ''}${log ? ` — log: \`${log}\`` : ''}`;
  }));
}

await fs.mkdir(path.dirname(reportPath), { recursive: true });
await fs.writeFile(reportPath, `${lines.join('\n')}\n`, 'utf8');
process.stdout.write(`Report: ${path.relative(root, reportPath)}\n`);
if (!passed) process.exitCode = 1;
