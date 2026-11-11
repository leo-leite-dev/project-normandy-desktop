import { execFile as execFileCallback } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { extractOfficialExecutable, provisionRuntime, validateDownloadUrl } from './provision-opencode-v2.mjs';

const execFile = promisify(execFileCallback);
const fixtures = new Set();

async function temporaryDirectory() {
  const path = await mkdtemp(join(tmpdir(), 'normandy-opencode-provision-'));
  fixtures.add(path);
  return path;
}

async function createZip(destination, files) {
  const powershell = process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const script = '$ErrorActionPreference = \'Stop\'; '
    + '$files = ConvertFrom-Json $env:NORMANDY_TEST_FILES; '
    + 'Compress-Archive -LiteralPath $files -DestinationPath $env:NORMANDY_TEST_ARCHIVE -Force';
  await execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true,
    timeout: 30_000,
    maxBuffer: 64 * 1024,
    env: {
      ...process.env,
      NORMANDY_TEST_FILES: JSON.stringify(files),
      NORMANDY_TEST_ARCHIVE: destination,
    },
  });
}

afterEach(async () => {
  await Promise.all([...fixtures].map((path) => rm(path, { recursive: true, force: true })));
  fixtures.clear();
});

describe('provisionamento OpenCode v2.2.5', () => {
  it('aceita a URL da release e dos hosts oficiais de asset', () => {
    expect(validateDownloadUrl('https://github.com/anomalyco/opencode/releases/download/v2.2.5/opencode-windows-x64.zip').hostname)
      .toBe('github.com');
    expect(validateDownloadUrl('https://release-assets.githubusercontent.com/asset').hostname)
      .toBe('release-assets.githubusercontent.com');
  });

  it.each([
    'http://github.com/anomalyco/opencode/releases/download/v2.2.5/opencode-windows-x64.zip',
    'https://example.invalid/opencode-windows-x64.zip',
    'https://user:password@github.com/anomalyco/opencode/releases/download/v2.2.5/opencode-windows-x64.zip',
    'https://github.com:8443/anomalyco/opencode/releases/download/v2.2.5/opencode-windows-x64.zip',
  ])('recusa origem fora do limite de confiança: %s', (url) => {
    expect(() => validateDownloadUrl(url)).toThrow('hosts oficiais');
  });

  it.skipIf(process.platform !== 'win32')('extrai somente o executável da raiz do ZIP em um destino isolado', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'opencode.exe');
    const archive = join(root, 'release.zip');
    const destination = join(root, 'staging', 'opencode.exe');
    const bytes = Buffer.from('fixture executable bytes');
    await writeFile(source, bytes);
    await mkdir(join(root, 'staging'));
    await createZip(archive, [source]);

    await extractOfficialExecutable(archive, destination);

    expect(await readFile(destination)).toEqual(bytes);
  });

  it.skipIf(process.platform !== 'win32')('recusa conteúdo adicional no ZIP sem extrair nenhum arquivo', async () => {
    const root = await temporaryDirectory();
    const executable = join(root, 'opencode.exe');
    const extra = join(root, 'extra.txt');
    const archive = join(root, 'release.zip');
    const destination = join(root, 'staging', 'opencode.exe');
    await writeFile(executable, 'fixture executable bytes');
    await writeFile(extra, 'unexpected content');
    await mkdir(join(root, 'staging'));
    await createZip(archive, [executable, extra]);

    await expect(extractOfficialExecutable(archive, destination)).rejects.toThrow('extrair apenas opencode.exe');
    await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.skipIf(process.platform !== 'win32')('não substitui um executável local que falha na validação', async () => {
    const root = await temporaryDirectory();
    const destination = join(root, 'opencode.exe');
    const original = Buffer.from('existing file must remain untouched');
    await writeFile(destination, original);

    await expect(provisionRuntime({ destinationDirectory: root })).rejects.toThrow('SHA-256');

    expect(await readFile(destination)).toEqual(original);
  });
});
