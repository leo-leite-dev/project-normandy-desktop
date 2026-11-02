import { spawnSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const npmCli = join(dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
const architecture = process.argv.includes('arm64') ? 'arm64' : 'x64';
const targetTriple = architecture === 'x64' ? 'x86_64-pc-windows-msvc' : 'aarch64-pc-windows-msvc';
const target = join(root, 'src-tauri', 'target', targetTriple, 'release');
const executable = join(target, 'normandy-desktop.exe');
const manifest = join(root, 'packaging', 'msix', 'Package.appxmanifest');
const assetSource = join(root, 'packaging', 'msix', 'Assets');
const outputDirectory = join(root, 'artifacts', 'msix');
const output = join(outputDirectory, `NormandyDesktop-${architecture}.msix`);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} terminou com código ${result.status ?? 'desconhecido'}.`);
}

function findMakeAppx() {
  const kits = join(process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)', 'Windows Kits', '10', 'bin');
  if (!existsSync(kits)) throw new Error('Windows SDK não encontrado. Instale o SDK pelo Visual Studio Installer.');
  const versions = (awaitImport('node:fs')).readdirSync(kits, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => b.localeCompare(a, undefined, { numeric: true }));
  for (const version of versions) {
    const candidate = join(kits, version, 'x64', 'makeappx.exe');
    if (existsSync(candidate)) return candidate;
  }
  throw new Error('MakeAppx.exe não encontrado no Windows SDK.');
}

function awaitImport(name) {
  return name === 'node:fs' ? requireFs : undefined;
}

import * as requireFs from 'node:fs';

if (process.platform !== 'win32') throw new Error('O empacotamento MSIX deve ser executado no Windows.');
if (!existsSync(assetSource)) throw new Error('Assets ausentes; execute npm run msix:assets.');

// Cargo/rustup were installed for this user; add the path only to the child build process.
const cargoBin = join(process.env.USERPROFILE ?? '', '.cargo', 'bin');
const env = { ...process.env, PATH: `${cargoBin};${process.env.PATH ?? ''}` };
run(process.execPath, [npmCli, 'run', 'tauri', '--', 'build', '--target', targetTriple, '--no-bundle'], { env });
if (!existsSync(executable)) throw new Error(`Executável release não encontrado: ${executable}`);

const stage = await mkdtemp(join(tmpdir(), 'normandy-msix-'));
try {
  await mkdir(join(stage, 'Assets'), { recursive: true });
  await cp(executable, join(stage, 'normandy-desktop.exe'));
  const manifestXml = await readFile(manifest, 'utf8');
  const architectureAttribute = /ProcessorArchitecture="(?:x64|arm64)"/;
  if (!architectureAttribute.test(manifestXml)) {
    throw new Error('ProcessorArchitecture ausente ou inválido no manifesto MSIX.');
  }
  await writeFile(
    join(stage, 'AppxManifest.xml'),
    manifestXml.replace(architectureAttribute, `ProcessorArchitecture="${architecture}"`),
    'utf8',
  );
  await cp(assetSource, join(stage, 'Assets'), { recursive: true });
  await mkdir(outputDirectory, { recursive: true });
  await rm(output, { force: true });
  run(findMakeAppx(), ['pack', '/d', stage, '/p', output, '/o']);
} finally {
  await rm(stage, { recursive: true, force: true });
}

console.log(`MSIX sem assinatura gerado: ${output}`);
console.log('Não instale este pacote de preparação. Envie-o ao Partner Center para validação e assinatura da Store.');
