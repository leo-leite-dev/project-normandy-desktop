import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, statfs, writeFile } from 'node:fs/promises';
import { join, resolve, sep } from 'node:path';
import {
  appPaths,
  assertNoOpenCodeProcesses,
  copyTreeVerified,
  executeMigration,
  planMigration,
} from './migrate-opencode-v2.mjs';

const sourceIdentifier = 'com.normandy.desktop';
const targetIdentifier = 'com.normandy.desktop2';
const runtimePath = join(process.cwd(), '.opencode-v2.2.5', 'opencode.exe');
const defaultLegacyExecutable = join(
  process.env.APPDATA ?? '', 'npm', 'node_modules', 'opencode-ai', 'bin', 'opencode.exe',
);
const minimumFreeBytes = 1024 * 1024 * 1024;

function copyDestination(root, relativePath) {
  return join(root, ...relativePath.split('/'));
}

async function copyDirectory(source, destination) {
  await mkdir(join(destination, '..'), { recursive: true });
  return copyTreeVerified(source, destination);
}

function assertInventoryMatches(expected, copied, label) {
  if (expected.files !== copied.files || expected.directories !== copied.directories || expected.bytes !== copied.bytes) {
    throw new Error(`O inventário de ${label} mudou entre o plano e a cópia sandbox.`);
  }
}

function requiredSnapshotObjectArgument(argv) {
  const index = argv.indexOf('--require-snapshot-object');
  if (index < 0 || !argv[index + 1]) {
    throw new Error('--require-snapshot-object exige o caminho relativo do objeto ausente observado anteriormente.');
  }
  const value = argv[index + 1];
  if (isAbsolute(value) || value.split(/[\\/]+/u).some((part) => part === '..' || part === '')) {
    throw new Error('O caminho do objeto obrigatório deve ser relativo à origem OpenCode e não pode sair dela.');
  }
  return value;
}

async function sha256File(path) {
  const bytes = await readFile(path);
  return createHash('sha256').update(bytes).digest('hex');
}

async function validateIsolatedCopy() {
  if (!process.argv.includes('--execute-isolated-copy')) {
    throw new Error('Confirme explicitamente a cópia sandbox usando --execute-isolated-copy.');
  }
  if (process.platform !== 'win32') throw new Error('A validação isolada requer Windows.');

  const requiredObjectRelativePath = requiredSnapshotObjectArgument(process.argv.slice(2));
  const sourceEnvironment = {
    ...process.env,
    NORMANDY_SOURCE_APP_IDENTIFIER: sourceIdentifier,
    NORMANDY_TARGET_APP_IDENTIFIER: targetIdentifier,
  };
  const source = appPaths(sourceEnvironment);
  const temporaryRoot = join(process.env.LOCALAPPDATA ?? '', 'Temp', 'opencode');
  const normalizedTemp = resolve(temporaryRoot).toLocaleLowerCase('en-US');
  const normalizedLocal = resolve(process.env.LOCALAPPDATA ?? '').toLocaleLowerCase('en-US');
  if (!process.env.LOCALAPPDATA || !normalizedTemp.startsWith(`${normalizedLocal}${sep.toLocaleLowerCase('en-US')}`)) {
    throw new Error('O diretório temporário isolado não pôde ser validado sob LOCALAPPDATA.');
  }

  await assertNoOpenCodeProcesses();
  const plan = await planMigration(sourceEnvironment);
  await mkdir(temporaryRoot, { recursive: true });
  const storage = await statfs(temporaryRoot);
  const sourceBytes = Object.values(plan.sourceSummary).reduce((total, item) => total + item.bytes, 0);
  const requiredFreeBytes = sourceBytes * 3 + minimumFreeBytes;
  const freeBytes = Number(storage.bavail) * Number(storage.bsize);
  if (freeBytes < requiredFreeBytes) {
    throw new Error(`Espaço insuficiente para cópia, staging e validação isolada: necessário ${requiredFreeBytes} bytes; disponível ${freeBytes} bytes.`);
  }

  const sandbox = await mkdtemp(join(temporaryRoot, 'normandy-desktop2-migration-'));
  const sourceProfile = join(sandbox, 'legacy');
  const home = join(sourceProfile, 'user');
  const local = join(sourceProfile, 'local');
  const roaming = join(sourceProfile, 'roaming');
  const copied = {};
  let requiredSnapshotSha256 = null;

  try {
    copied.projectConfig = await copyDirectory(source.projectConfigSource, copyDestination(home, '.config/opencode'));
    copied.projectData = await copyDirectory(source.projectDataSource, copyDestination(home, '.local/share/opencode'));
    copied.personalData = await copyDirectory(source.personalDataSource, copyDestination(local, `${sourceIdentifier}/opencode-personal/data/opencode`));
    copied.personalWorkspace = await copyDirectory(source.personalWorkspace, copyDestination(local, `${sourceIdentifier}/opencode-personal/workspace`));
    assertInventoryMatches(plan.sourceSummary.projectConfig, copied.projectConfig, 'configuração de Projeto');
    assertInventoryMatches(plan.sourceSummary.projectData, copied.projectData, 'dados de Projeto');
    assertInventoryMatches(plan.sourceSummary.personalData, copied.personalData, 'dados pessoais');
    assertInventoryMatches(plan.sourceSummary.personalWorkspace, copied.personalWorkspace, 'workspace pessoal');
    const personalitySource = source.personalityFile;
    const personalityDestination = copyDestination(roaming, `${sourceIdentifier}/PERSONALITY.md`);
    await mkdir(join(personalityDestination, '..'), { recursive: true });
    await copyFile(personalitySource, personalityDestination, constants.COPYFILE_EXCL);
    if (await sha256File(personalitySource) !== await sha256File(personalityDestination)) {
      throw new Error('PERSONALITY.md divergiu durante a criação da cópia sandbox.');
    }

    await assertNoOpenCodeProcesses();
    const environment = {
      ...process.env,
      USERPROFILE: home,
      LOCALAPPDATA: local,
      APPDATA: roaming,
      NORMANDY_SOURCE_APP_IDENTIFIER: sourceIdentifier,
      NORMANDY_TARGET_APP_IDENTIFIER: targetIdentifier,
    };
    const legacyExecutable = process.argv.includes('--v1-executable')
      ? process.argv[process.argv.indexOf('--v1-executable') + 1]
      : process.env.NORMANDY_OPENCODE_V1_EXECUTABLE ?? defaultLegacyExecutable;
    if (!legacyExecutable) throw new Error('Informe o executável OpenCode v1.19.4 com --v1-executable.');
    const result = await executeMigration({
      environment,
      isolatedValidation: true,
      executable: runtimePath,
      legacyExecutable,
      requiredSnapshotObjectRelativePath: requiredObjectRelativePath,
    });
    requiredSnapshotSha256 = result.requiredSnapshotObject?.sha256 ?? null;
    const report = {
      success: true,
      runtimeV1: 'OpenCode 1.19.4',
      runtimeV2: 'OpenCode v2.2.5',
      sourceIdentifier,
      targetIdentifier,
      sourceCopies: copied,
      requiredSnapshotObject: { relativePath: requiredObjectRelativePath, sha256: requiredSnapshotSha256 },
      migrationValidation: result.validation,
      sourceDataModified: false,
      realTargetActivated: false,
    };
    const reportPath = join(temporaryRoot, `normandy-desktop2-migration-result-${Date.now()}.json`);
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`, { flag: 'wx' });
    await rm(sandbox, { recursive: true, force: true });
    console.log(JSON.stringify({ ...report, reportPath, sandboxRemovedAfterValidation: true }, null, 2));
  } catch (error) {
    const failure = {
      success: false,
      sourceIdentifier,
      targetIdentifier,
      requiredSnapshotObject: { relativePath: requiredObjectRelativePath, sha256: requiredSnapshotSha256 },
      sourceCopiesCompleted: copied,
      error: error instanceof Error ? error.message : 'erro desconhecido',
      originalsModified: false,
      sandboxPreserved: sandbox,
    };
    await writeFile(join(sandbox, 'migration-validation-failure.json'), `${JSON.stringify(failure, null, 2)}\n`, { flag: 'wx', mode: 0o600 }).catch(() => undefined);
    console.error(`Validação sandbox não concluída; cópia diagnóstica preservada em ${sandbox}. ${failure.error}`);
    process.exitCode = 1;
  }
}

validateIsolatedCopy().catch((error) => {
  console.error(`Validação sandbox bloqueada antes da cópia: ${error instanceof Error ? error.message : 'erro desconhecido'}`);
  process.exitCode = 1;
});
