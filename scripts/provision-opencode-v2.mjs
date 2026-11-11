import { constants, createReadStream, createWriteStream } from 'node:fs';
import { copyFile, link, lstat, mkdir, mkdtemp, rm } from 'node:fs/promises';
import { execFile as execFileCallback } from 'node:child_process';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  OPENCODE_V2_VERSION,
  OPENCODE_V2_WINDOWS_X64_ARCHIVE_BYTES,
  OPENCODE_V2_WINDOWS_X64_ARCHIVE_SHA256,
  OPENCODE_V2_WINDOWS_X64_ARCHIVE_URL,
  OPENCODE_V2_WINDOWS_X64_SHA256,
} from './migrate-opencode-v2.mjs';

const execFile = promisify(execFileCallback);
const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const defaultRuntimeDirectory = join(repositoryRoot, '.opencode-v2.2.5');
const allowedDownloadHosts = new Set([
  'github.com',
  'release-assets.githubusercontent.com',
  'objects.githubusercontent.com',
]);
const maximumRedirects = 5;
const executableMaximumBytes = 512 * 1024 * 1024;

export function validateDownloadUrl(value) {
  const url = value instanceof URL ? value : new URL(value);
  if (url.protocol !== 'https:' || !allowedDownloadHosts.has(url.hostname.toLowerCase())
    || url.username || url.password || url.port || url.hash) {
    throw new Error('A aquisição do OpenCode só aceita HTTPS nos hosts oficiais da release.');
  }
  return url;
}

async function sha256(path) {
  const digest = createHash('sha256');
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return digest.digest('hex');
}

async function verifyExecutable(path) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('O provisionamento atual oferece somente o OpenCode v2.2.5 para Windows x64.');
  }
  const metadata = await lstat(path).catch(() => null);
  if (!metadata?.isFile() || metadata.isSymbolicLink() || metadata.size <= 0 || metadata.size > executableMaximumBytes) {
    throw new Error('O OpenCode v2.2.5 precisa ser um executável regular dentro do limite de tamanho.');
  }
  if ((await sha256(path)).toLowerCase() !== OPENCODE_V2_WINDOWS_X64_SHA256) {
    throw new Error('O SHA-256 do executável não corresponde à release oficial OpenCode v2.2.5 Windows x64.');
  }

  const powershell = process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const signatureQuery = '$signature = Get-AuthenticodeSignature -LiteralPath $env:NORMANDY_RUNTIME_PATH; '
    + 'if ($signature.Status -ne \'Valid\') { exit 1 }; $signature.Status';
  const signature = await execFile(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', signatureQuery,
  ], {
    windowsHide: true,
    timeout: 15_000,
    maxBuffer: 64 * 1024,
    env: { ...process.env, NORMANDY_RUNTIME_PATH: path },
  }).catch(() => {
    throw new Error('A assinatura Authenticode do OpenCode v2.2.5 não pôde ser validada.');
  });
  if (signature.stdout.trim() !== 'Valid') {
    throw new Error('A assinatura Authenticode do OpenCode v2.2.5 não é válida.');
  }

  const version = await execFile(path, ['--version'], {
    windowsHide: true,
    timeout: 10_000,
    maxBuffer: 64 * 1024,
  }).catch(() => {
    throw new Error('Não foi possível executar a verificação --version do OpenCode.');
  });
  if (version.stdout.trim() !== `opencode v${OPENCODE_V2_VERSION}`) {
    throw new Error('O executável validado não informou OpenCode v2.2.5.');
  }
}

async function releaseResponse() {
  let url = validateDownloadUrl(OPENCODE_V2_WINDOWS_X64_ARCHIVE_URL);
  for (let redirects = 0; redirects <= maximumRedirects; redirects += 1) {
    const response = await fetch(url, {
      redirect: 'manual',
      headers: { Accept: 'application/octet-stream', 'User-Agent': 'Normandy-Desktop-runtime-provisioner' },
      signal: AbortSignal.timeout(5 * 60 * 1000),
    }).catch(() => {
      throw new Error('Não foi possível acessar a release oficial do OpenCode v2.2.5.');
    });
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get('location');
      await response.body?.cancel().catch(() => undefined);
      if (!location || redirects === maximumRedirects) {
        throw new Error('A release oficial do OpenCode excedeu o limite de redirecionamentos.');
      }
      url = validateDownloadUrl(new URL(location, url));
      continue;
    }
    if (!response.ok || !response.body) {
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`A release oficial do OpenCode respondeu HTTP ${response.status}.`);
    }
    validateDownloadUrl(response.url || url);
    const contentType = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (contentType && !['application/zip', 'application/octet-stream'].includes(contentType)) {
      await response.body.cancel().catch(() => undefined);
      throw new Error('A release oficial não retornou um arquivo ZIP.');
    }
    const contentLength = response.headers.get('content-length');
    if (contentLength && Number(contentLength) !== OPENCODE_V2_WINDOWS_X64_ARCHIVE_BYTES) {
      await response.body.cancel().catch(() => undefined);
      throw new Error('O tamanho do arquivo ZIP não corresponde ao asset oficial fixado.');
    }
    return response;
  }
  throw new Error('A release oficial do OpenCode não pôde ser resolvida.');
}

async function downloadArchive(path) {
  const response = await releaseResponse();
  const hash = createHash('sha256');
  let receivedBytes = 0;
  const verifyStream = new Transform({
    transform(chunk, _encoding, callback) {
      receivedBytes += chunk.length;
      if (receivedBytes > OPENCODE_V2_WINDOWS_X64_ARCHIVE_BYTES) {
        callback(new Error('O ZIP excedeu o tamanho oficial permitido.'));
        return;
      }
      hash.update(chunk);
      callback(null, chunk);
    },
  });
  await pipeline(
    Readable.fromWeb(response.body),
    verifyStream,
    createWriteStream(path, { flags: 'wx', mode: 0o600 }),
  ).catch(() => {
    throw new Error('O download do OpenCode v2.2.5 foi interrompido ou excedeu o limite.');
  });
  if (receivedBytes !== OPENCODE_V2_WINDOWS_X64_ARCHIVE_BYTES
    || hash.digest('hex') !== OPENCODE_V2_WINDOWS_X64_ARCHIVE_SHA256) {
    throw new Error('O tamanho ou SHA-256 do ZIP não corresponde ao asset oficial imutável OpenCode v2.2.5.');
  }
}

export async function extractOfficialExecutable(archivePath, executablePath) {
  const powershell = process.env.SystemRoot
    ? join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    : 'powershell.exe';
  const extraction = [
    '$ErrorActionPreference = \'Stop\'',
    'Add-Type -AssemblyName System.IO.Compression.FileSystem',
    '$zip = [System.IO.Compression.ZipFile]::OpenRead($env:NORMANDY_ARCHIVE_PATH)',
    'try {',
    '  $entries = @($zip.Entries)',
    '  if ($entries.Count -ne 1 -or $entries[0].FullName -cne \'opencode.exe\') { throw \'Unexpected archive contents\' }',
    '  $entry = $entries[0]',
    '  $mode = ($entry.ExternalAttributes -shr 16) -band 0xF000',
    '  if ($mode -eq 0xA000 -or $entry.Length -le 0 -or $entry.Length -gt 536870912) { throw \'Unsafe executable entry\' }',
    '  $source = $entry.Open()',
    '  $target = [System.IO.File]::Open($env:NORMANDY_EXTRACTED_PATH, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write, [System.IO.FileShare]::None)',
    '  try { $source.CopyTo($target); $target.Flush($true) } finally { $target.Dispose(); $source.Dispose() }',
  '}',
  'finally { $zip.Dispose() }',
  ].join('\n');
  await execFile(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command', extraction,
  ], {
    windowsHide: true,
    timeout: 60_000,
    maxBuffer: 64 * 1024,
    env: {
      ...process.env,
      NORMANDY_ARCHIVE_PATH: archivePath,
      NORMANDY_EXTRACTED_PATH: executablePath,
    },
  }).catch(() => {
    throw new Error('Não foi possível extrair apenas opencode.exe do ZIP oficial validado.');
  });
}

async function existingRuntime(path) {
  const metadata = await lstat(path).catch(() => null);
  if (!metadata) return false;
  await verifyExecutable(path);
  return true;
}

export async function provisionRuntime({ destinationDirectory = defaultRuntimeDirectory, sourceExecutable } = {}) {
  if (process.platform !== 'win32' || process.arch !== 'x64') {
    throw new Error('O provisionamento atual oferece somente Windows x64.');
  }
  const directory = resolve(destinationDirectory);
  const destination = join(directory, 'opencode.exe');
  await mkdir(directory, { recursive: true });
  const directoryMetadata = await lstat(directory);
  if (!directoryMetadata.isDirectory() || directoryMetadata.isSymbolicLink()) {
    throw new Error('O diretório do runtime precisa ser um diretório regular, não um link.');
  }
  if (await existingRuntime(destination)) {
    return { path: destination, status: 'already-valid', downloaded: false };
  }

  const staging = await mkdtemp(join(directory, '.opencode-v2.2.5-provision-'));
  const stagedExecutable = join(staging, 'opencode.exe');
  try {
    if (sourceExecutable) {
      await verifyExecutable(resolve(sourceExecutable));
      await copyFile(resolve(sourceExecutable), stagedExecutable, constants.COPYFILE_EXCL);
    } else {
      const archive = join(staging, 'opencode-windows-x64.zip');
      console.log('Obtendo o runtime OpenCode v2.2.5 da release oficial; ele só é baixado quando falta um executável válido.');
      await downloadArchive(archive);
      await extractOfficialExecutable(archive, stagedExecutable);
    }
    await verifyExecutable(stagedExecutable);
    try {
      await link(stagedExecutable, destination);
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error;
      if (await existingRuntime(destination)) {
        return { path: destination, status: 'already-valid', downloaded: false };
      }
      throw new Error('O destino do runtime apareceu durante o provisionamento e não será sobrescrito.');
    }
    return { path: destination, status: 'provisioned', downloaded: !sourceExecutable };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

function parseArguments(argv) {
  let destinationDirectory = defaultRuntimeDirectory;
  let sourceExecutable;
  for (let index = 0; index < argv.length; index += 1) {
    if (argv[index] === '--destination-dir') {
      destinationDirectory = argv[index + 1];
      if (!destinationDirectory) throw new Error('--destination-dir exige um caminho.');
      index += 1;
    } else if (argv[index] === '--source-exe') {
      sourceExecutable = argv[index + 1];
      if (!sourceExecutable) throw new Error('--source-exe exige um caminho para validação offline.');
      index += 1;
    } else if (argv[index] !== '--help' && argv[index] !== '-h') {
      throw new Error(`Argumento desconhecido: ${argv[index]}`);
    }
  }
  return { destinationDirectory, sourceExecutable };
}

async function main(argv) {
  if (argv.includes('--help') || argv.includes('-h')) {
    console.log('Uso: node scripts/provision-opencode-v2.mjs [--destination-dir <pasta>] [--source-exe <exe-validado>]');
    return;
  }
  const result = await provisionRuntime(parseArguments(argv));
  console.log(result.status === 'already-valid'
    ? 'OpenCode v2.2.5 já está provisionado e validado; nenhum download foi feito.'
    : result.downloaded
      ? 'OpenCode v2.2.5 foi provisionado e validado para os bundles Tauri.'
      : 'Cópia isolada do runtime OpenCode v2.2.5 foi validada; nenhum download foi feito.');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`Provisionamento do OpenCode bloqueado: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
    process.exitCode = 1;
  });
}
