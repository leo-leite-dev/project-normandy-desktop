import { lstat, readdir, statfs } from 'node:fs/promises';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const SCRIPT_DIRECTORY = dirname(fileURLToPath(import.meta.url));
const DEFAULT_TARGET_DIRECTORY = resolve(SCRIPT_DIRECTORY, '../src-tauri/target');
const GLOBAL_OPENCODE_DIRECTORY = join(homedir(), '.local', 'share', 'opencode');
const DEFAULT_STALE_DAYS = 30;
const DEFAULT_ALERT_THRESHOLDS = Object.freeze({
  targetGrowthBytes: 2 * 1024 ** 3,
  databaseGrowthBytes: 0.5 * 1024 ** 3,
  diskFreeDropBytes: 5 * 1024 ** 3,
});
const CANONICAL_TARGETS = new Set(['debug', 'release', 'x86_64-pc-windows-msvc']);
const TEMPORARY_TARGET_NAME = /^(?:agent-fix-validation|audit-tests|desktop2-release-check|layout-review|project-profile-fix-validation|production-main-[a-f0-9]+|validation(?:-[a-z0-9][a-z0-9-]*)?)$/i;
const PRESERVED_EXTENSIONS = new Set([
  '.exe', '.dll', '.msi', '.msix', '.msixbundle', '.appx', '.appxbundle',
  '.db', '.sqlite', '.sqlite3', '.wal', '.shm',
]);
const PRESERVED_PATH_SEGMENTS = new Set([
  'auth', 'backups', 'data', 'history', 'memories', 'memory', 'session', 'sessions',
]);

function isPreservedPath(relativePath) {
  const segments = relativePath.split(/[\\/]+/);
  const extension = segments.at(-1)?.match(/\.[^.]+$/)?.[0]?.toLowerCase() ?? '';
  return PRESERVED_EXTENSIONS.has(extension)
    || segments.some((segment) => PRESERVED_PATH_SEGMENTS.has(segment.toLowerCase()))
    || segments.some((segment) => /^auth\.json$/i.test(segment));
}

async function measureDirectory(directory) {
  let logicalBytes = 0;
  let recoverableLogicalBytes = 0;
  let newestFileTime = 0;
  let fileCount = 0;
  const pending = [directory];

  while (pending.length > 0) {
    const current = pending.pop();
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!entry.isFile()) continue;

      const metadata = await lstat(path);
      logicalBytes += metadata.size;
      fileCount += 1;
      newestFileTime = Math.max(newestFileTime, metadata.mtimeMs);
      if (!isPreservedPath(path.slice(directory.length + 1))) {
        recoverableLogicalBytes += metadata.size;
      }
    }
  }

  if (fileCount === 0) newestFileTime = (await lstat(directory)).mtimeMs;
  return { logicalBytes, recoverableLogicalBytes, newestFileTime, fileCount };
}

export async function inventoryTargetDirectory(targetDirectory, { now = Date.now(), staleDays = DEFAULT_STALE_DAYS } = {}) {
  if (!Number.isSafeInteger(staleDays) || staleDays < 1 || staleDays > 3650) {
    throw new Error('O prazo de antiguidade deve ser um número inteiro entre 1 e 3650 dias.');
  }

  const entries = await readdir(targetDirectory, { withFileTypes: true });
  const retained = [];
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
    const path = join(targetDirectory, entry.name);
    if (CANONICAL_TARGETS.has(entry.name) || /^opencode-contract-profile-/i.test(entry.name)) {
      retained.push(entry.name);
      continue;
    }
    if (!TEMPORARY_TARGET_NAME.test(entry.name)) continue;

    const measurement = await measureDirectory(path);
    const ageDays = Math.max(0, Math.floor((now - measurement.newestFileTime) / 86_400_000));
    candidates.push({
      name: entry.name,
      path,
      ageDays,
      stale: ageDays >= staleDays,
      ...measurement,
    });
  }

  return { retained: retained.sort(), candidates: candidates.sort((left, right) => left.name.localeCompare(right.name)) };
}

function fileIdentity(metadata, path) {
  if (typeof metadata.ino !== 'bigint' || metadata.ino === 0n || typeof metadata.dev !== 'bigint') {
    return `path:${resolve(path).toLowerCase()}`;
  }
  return `${metadata.dev}:${metadata.ino}`;
}

function allocatedFileBytes(metadata) {
  return typeof metadata.blocks === 'bigint' && metadata.blocks > 0n ? metadata.blocks * 512n : metadata.size;
}

export async function measurePhysicalDirectory(directory) {
  let logicalBytes = 0n;
  let physicalAllocatedBytes = 0n;
  let fileCount = 0;
  let fallbackFiles = 0;
  let fallbackLogicalBytes = 0n;
  const identities = new Set();
  const pending = [directory];

  while (pending.length > 0) {
    const current = pending.pop();
    const entries = await readdir(current, { withFileTypes: true });
    for (const entry of entries) {
      const path = join(current, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        pending.push(path);
        continue;
      }
      if (!entry.isFile()) continue;

      const metadata = await lstat(path, { bigint: true });
      logicalBytes += metadata.size;
      fileCount += 1;
      if ((typeof metadata.blocks !== 'bigint' || metadata.blocks === 0n) && metadata.size > 0n) {
        fallbackFiles += 1;
        fallbackLogicalBytes += metadata.size;
      }
      const identity = fileIdentity(metadata, path);
      if (identities.has(identity)) continue;
      identities.add(identity);
      physicalAllocatedBytes += allocatedFileBytes(metadata);
    }
  }

  return {
    logicalBytes: Number(logicalBytes),
    physicalAllocatedBytes: Number(physicalAllocatedBytes),
    fileCount,
    uniqueFiles: identities.size,
    hardlinkAliases: fileCount - identities.size,
    fallbackFiles,
    fallbackLogicalBytes: Number(fallbackLogicalBytes),
  };
}

export async function measureDatabaseFiles(directory = GLOBAL_OPENCODE_DIRECTORY) {
  const names = ['opencode.db', 'opencode.db-wal', 'opencode.db-shm'];
  const components = [];
  const identities = new Set();
  let logicalBytes = 0n;
  let physicalAllocatedBytes = 0n;

  for (const name of names) {
    const path = join(directory, name);
    let metadata;
    try {
      metadata = await lstat(path, { bigint: true });
    } catch (error) {
      if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') continue;
      throw error;
    }
    if (!metadata.isFile() || metadata.isSymbolicLink()) continue;
    logicalBytes += metadata.size;
    const identity = fileIdentity(metadata, path);
    const allocatedBytes = identities.has(identity) ? 0n : allocatedFileBytes(metadata);
    identities.add(identity);
    physicalAllocatedBytes += allocatedBytes;
    components.push({ name, logicalBytes: Number(metadata.size), physicalAllocatedBytes: Number(allocatedBytes) });
  }

  const databaseExists = components.some((component) => component.name === 'opencode.db');
  return {
    exists: databaseExists,
    logicalBytes: databaseExists ? Number(logicalBytes) : null,
    physicalAllocatedBytes: databaseExists ? Number(physicalAllocatedBytes) : null,
    components,
  };
}

export async function measureDiskFreeBytes(path) {
  const info = await statfs(path, { bigint: true });
  return Number(info.bavail * info.bsize);
}

export async function measureOptionalDiskFreeBytes(path) {
  try {
    return await measureDiskFreeBytes(path);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') return null;
    throw error;
  }
}

export function compareMeasurements(current, baseline, thresholds = DEFAULT_ALERT_THRESHOLDS) {
  const comparisons = [
    ['targetPhysicalBytes', 'Rust/Tauri', thresholds.targetGrowthBytes, 'increase'],
    ['databasePhysicalBytes', 'Banco OpenCode', thresholds.databaseGrowthBytes, 'increase'],
    ['targetDiskFreeBytes', 'Espaço livre do volume do target', thresholds.diskFreeDropBytes, 'decrease'],
    ['databaseDiskFreeBytes', 'Espaço livre do volume do banco', thresholds.diskFreeDropBytes, 'decrease'],
  ];
  const alerts = [];
  const changes = [];

  for (const [key, label, threshold, direction] of comparisons) {
    const before = baseline[key];
    const after = current[key];
    if (!Number.isSafeInteger(before) || !Number.isSafeInteger(after)) continue;
    const delta = after - before;
    changes.push({ key, label, delta });
    const exceeded = direction === 'increase' ? delta >= threshold : delta <= -threshold;
    if (exceeded) alerts.push({ key, label, delta, direction });
  }
  return { changes, alerts };
}

function gibibytes(bytes) {
  return `${(bytes / 1024 ** 3).toFixed(2)} GiB`;
}

function parseArguments(args) {
  const options = {
    staleDays: DEFAULT_STALE_DAYS,
    baseline: null,
    baselineJsonUsed: false,
    thresholds: { ...DEFAULT_ALERT_THRESHOLDS },
  };
  const baselineOptions = new Map([
    ['--baseline-target-bytes', 'targetPhysicalBytes'],
    ['--baseline-database-bytes', 'databasePhysicalBytes'],
    ['--baseline-target-free-bytes', 'targetDiskFreeBytes'],
    ['--baseline-database-free-bytes', 'databaseDiskFreeBytes'],
  ]);
  const numericOptions = new Map([
    ['--stale-days', ['staleDays', 1, 3650]],
    ['--target-growth-gib', ['targetGrowthBytes', 0.01, 1024]],
    ['--database-growth-gib', ['databaseGrowthBytes', 0.01, 1024]],
    ['--free-space-drop-gib', ['diskFreeDropBytes', 0.01, 1024]],
  ]);

  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--baseline-json') {
      if (options.baseline) throw new Error('Informe apenas um formato de baseline por execução.');
      const serialized = args[index + 1];
      if (!serialized) throw new Error('Informe o snapshot JSON anterior após --baseline-json.');
      let baseline;
      try { baseline = JSON.parse(serialized); }
      catch { throw new Error('O snapshot fornecido em --baseline-json não é JSON válido.'); }
      if (!baseline || typeof baseline !== 'object' || Array.isArray(baseline)) {
        throw new Error('O snapshot de comparação precisa ser um objeto JSON.');
      }
      options.baseline = baseline;
      options.baselineJsonUsed = true;
      index += 1;
      continue;
    }

    const name = argument.includes('=') ? argument.slice(0, argument.indexOf('=')) : argument;
    const baselineField = baselineOptions.get(name);
    if (baselineField) {
      if (options.baselineJsonUsed) throw new Error('Informe apenas um formato de baseline por execução.');
      const raw = argument.includes('=') ? argument.slice(argument.indexOf('=') + 1) : args[index + 1];
      const value = Number(raw);
      if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Informe bytes inteiros não negativos para ${name}.`);
      options.baseline ??= {};
      options.baseline[baselineField] = value;
      if (!argument.includes('=')) index += 1;
      continue;
    }

    const definition = numericOptions.get(name);
    if (!definition) throw new Error(`Opção desconhecida: ${argument}`);
    const [key, minimum, maximum] = definition;
    const raw = argument.includes('=') ? argument.slice(argument.indexOf('=') + 1) : args[index + 1];
    const value = Number(raw);
    if (!Number.isFinite(value) || value < minimum || value > maximum || (key === 'staleDays' && !Number.isSafeInteger(value))) {
      throw new Error(`Valor inválido para ${name}.`);
    }
    if (key === 'staleDays') options.staleDays = value;
    else options.thresholds[key] = Math.round(value * 1024 ** 3);
    if (!argument.includes('=')) index += 1;
  }

  const fields = ['targetPhysicalBytes', 'databasePhysicalBytes', 'targetDiskFreeBytes', 'databaseDiskFreeBytes'];
  if (options.baseline && fields.some((field) => options.baseline[field] !== null
    && (!Number.isSafeInteger(options.baseline[field]) || options.baseline[field] < 0))) {
    throw new Error('O snapshot deve conter valores inteiros não negativos em bytes.');
  }
  return options;
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  const { staleDays, thresholds } = options;
  const [target, database, targetDiskFreeBytes, databaseDiskFreeBytes] = await Promise.all([
    measurePhysicalDirectory(DEFAULT_TARGET_DIRECTORY),
    measureDatabaseFiles(),
    measureDiskFreeBytes(DEFAULT_TARGET_DIRECTORY),
    measureOptionalDiskFreeBytes(GLOBAL_OPENCODE_DIRECTORY),
  ]);
  const { retained, candidates } = await inventoryTargetDirectory(DEFAULT_TARGET_DIRECTORY, { staleDays });
  const stale = candidates.filter((candidate) => candidate.stale);
  const recoverableBytes = stale.reduce((total, candidate) => total + candidate.recoverableLogicalBytes, 0);
  const measurement = {
    targetPhysicalBytes: target.physicalAllocatedBytes,
    databasePhysicalBytes: database.physicalAllocatedBytes,
    targetDiskFreeBytes,
    databaseDiskFreeBytes,
  };

  console.log('Monitoramento de armazenamento somente de leitura (medição sob demanda).');
  console.log(`Rust/Tauri target: ${gibibytes(target.physicalAllocatedBytes)} físicos estimados; ${gibibytes(target.logicalBytes)} lógicos; ${target.fileCount} caminhos, ${target.uniqueFiles} IDs de arquivo únicos, ${target.hardlinkAliases} aliases de hardlink.`);
  console.log(`Banco global OpenCode: ${database.exists ? `${gibibytes(database.physicalAllocatedBytes)} físicos estimados (${gibibytes(database.logicalBytes)} lógicos)` : 'não encontrado'}.`);
  if (database.exists) {
    for (const component of database.components) {
      console.log(`  ${component.name}: ${gibibytes(component.physicalAllocatedBytes)} alocados`);
    }
  }
  console.log(`Espaço livre: volume do target ${gibibytes(targetDiskFreeBytes)}; volume dos dados OpenCode ${databaseDiskFreeBytes === null ? 'indisponível' : gibibytes(databaseDiskFreeBytes)}.`);
  if (target.fallbackFiles > 0) {
    console.log(`Aviso: ${target.fallbackFiles} arquivos (${gibibytes(target.fallbackLogicalBytes)} lógicos) não reportaram blocos alocados; para eles foi usado o tamanho lógico como estimativa.`);
  }
  if (options.baseline) {
    const comparison = compareMeasurements(measurement, options.baseline, thresholds);
    console.log('\nComparação com a medição anterior:');
    if (comparison.changes.length === 0) console.log('Sem valores de baseline comparáveis.');
    for (const change of comparison.changes) {
      const direction = change.delta > 0 ? '+' : '';
      console.log(`- ${change.label}: ${direction}${gibibytes(change.delta)}.`);
    }
    if (comparison.alerts.length === 0) console.log('Nenhum limite de crescimento excessivo foi atingido.');
    else for (const alert of comparison.alerts) {
      console.log(`ALERTA: ${alert.label} excedeu o limite configurado (${gibibytes(Math.abs(alert.delta))}).`);
    }
  } else {
    console.log('\nSem baseline anterior: o relatório não grava medições. Copie o snapshot abaixo e passe-o em --baseline-json na próxima execução.');
  }
  console.log(`SNAPSHOT ${JSON.stringify(measurement)}`);
  if (database.exists && databaseDiskFreeBytes !== null) {
    console.log(`BASELINE-ARGS --baseline-target-bytes ${target.physicalAllocatedBytes} --baseline-database-bytes ${database.physicalAllocatedBytes} --baseline-target-free-bytes ${targetDiskFreeBytes} --baseline-database-free-bytes ${databaseDiskFreeBytes}`);
  }

  console.log(`\nInventário de builds temporários: ${DEFAULT_TARGET_DIRECTORY}`);
  console.log(`Critério de antiguidade: sem arquivos alterados nos últimos ${staleDays} dias.`);
  console.log(`Preservados: ${retained.join(', ') || 'nenhum diretório encontrado'}`);
  console.log('Executáveis, bibliotecas DLL, instaladores e caminhos com dados/histórico/memórias são excluídos da estimativa recuperável.');
  if (candidates.length === 0) {
    console.log('Nenhum diretório temporário conhecido encontrado.');
  } else {
    console.log('\nDiretórios temporários conhecidos (tamanho lógico; não inclui hardlinks físicos):');
    for (const candidate of candidates) {
      const ageLabel = candidate.stale ? `antigo · ${candidate.ageDays} dias` : `recente · ${candidate.ageDays} dias`;
      console.log(`- ${candidate.name}: ${ageLabel}; total ${gibibytes(candidate.logicalBytes)}; estimativa recuperável ${gibibytes(candidate.recoverableLogicalBytes)}; ${candidate.fileCount} arquivos`);
    }
  }
  console.log(`\nEstimativa recuperável em diretórios antigos: ${gibibytes(recoverableBytes)} (tamanho lógico; pode diferir do espaço físico por hardlinks/NTFS).`);
  console.log('Nenhum baseline é persistido e nenhum arquivo, banco ou histórico é alterado.');
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : null;
if (invokedPath === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
