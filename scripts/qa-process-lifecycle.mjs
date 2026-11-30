import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import process from 'node:process';

const powershell = 'powershell.exe';

function runPowerShell(script) {
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  const output = execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], {
    encoding: 'utf8',
    windowsHide: true,
    timeout: 10_000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return output.trim();
}

function processIdentityScript() {
  return `
$ErrorActionPreference = 'Stop'
$items = @(Get-CimInstance Win32_Process | ForEach-Object { [pscustomobject]@{
  ProcessId = $_.ProcessId
  ParentProcessId = $_.ParentProcessId
  CreationDate = [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($_.CreationDate)
  ExecutablePath = $_.ExecutablePath
  CommandLine = $_.CommandLine
  Name = $_.Name
} })
$items | ConvertTo-Json -Compress -Depth 3
`;
}

function normalizeProcess(item) {
  return {
    pid: Number(item.ProcessId),
    parentPid: Number(item.ParentProcessId),
    createdAt: item.CreationDate == null ? '' : String(item.CreationDate),
    image: item.ExecutablePath == null ? '' : String(item.ExecutablePath),
    commandLine: item.CommandLine == null ? '' : String(item.CommandLine),
    name: item.Name == null ? '' : String(item.Name),
  };
}

export function processIdentityKey(item) {
  return [item.pid, item.createdAt, item.image.toLowerCase(), item.commandLine].join('\u0000');
}

export function mayCleanExecution({ rootExited, tasksIdle }) {
  return rootExited === true && tasksIdle === true;
}

export async function readTaskSnapshotWithinTimeout(readSnapshot, timeoutMs = 5_000) {
  if (typeof readSnapshot !== 'function' || !Number.isInteger(timeoutMs) || timeoutMs < 1) return null;
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(readSnapshot).then((snapshot) => (
        snapshot && Array.isArray(snapshot.activeOperations) ? snapshot : null
      ), () => null),
      new Promise((resolve) => { timer = setTimeout(() => resolve(null), timeoutMs); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function cimDateToTimestamp(value) {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})\.(\d{6})[+-]\d{3}$/.exec(value);
  if (!match) return Number.NaN;
  return Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6]), Number(match[7].slice(0, 3)));
}

export function descendantProcesses(snapshot, rootPid) {
  const byPid = new Map(snapshot.map((item) => [item.pid, item]));
  const root = byPid.get(rootPid);
  if (!root) return [];
  const rootKey = processIdentityKey(root);
  const selected = new Map([[rootPid, rootKey]]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of snapshot) {
      if (!selected.has(item.parentPid) || selected.has(item.pid)) continue;
      const parent = byPid.get(item.parentPid);
      if (!parent || !item.createdAt || !item.image || !item.commandLine || !parent.createdAt) continue;
      const childCreated = cimDateToTimestamp(item.createdAt);
      const parentCreated = cimDateToTimestamp(parent.createdAt);
      if (!Number.isFinite(childCreated) || !Number.isFinite(parentCreated) || childCreated < parentCreated) continue;
      selected.set(item.pid, processIdentityKey(item));
      changed = true;
    }
  }
  return snapshot.filter((item) => selected.get(item.pid) === processIdentityKey(item));
}

export function readWindowsProcessSnapshot() {
  if (process.platform !== 'win32') throw new Error('O rastreamento QA por identidade está disponível somente no Windows.');
  const output = runPowerShell(processIdentityScript());
  if (!output) return [];
  const parsed = JSON.parse(output);
  return (Array.isArray(parsed) ? parsed : [parsed]).map(normalizeProcess);
}

function terminateExactIdentity(identity) {
  const expected = JSON.stringify(identity);
  const encodedExpected = Buffer.from(expected, 'utf16le').toString('base64');
  const script = `
$ErrorActionPreference = 'Stop'
$expected = [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String('${encodedExpected}')) | ConvertFrom-Json
$item = Get-CimInstance Win32_Process -Filter "ProcessId = $($expected.pid)" -ErrorAction SilentlyContinue
if ($null -eq $item) { exit 0 }
$created = [System.Management.ManagementDateTimeConverter]::ToDmtfDateTime($item.CreationDate)
if ($created -ne [string]$expected.createdAt) { Write-Output 'identity-creation-mismatch'; exit 3 }
if ([string]$item.ExecutablePath -ne [string]$expected.image) { Write-Output 'identity-image-mismatch'; exit 3 }
if ([string]$item.CommandLine -ne [string]$expected.commandLine) { Write-Output 'identity-commandline-mismatch'; exit 3 }
$process = [Diagnostics.Process]::GetProcessById([int]$expected.pid)
try {
  if ([Math]::Abs(($process.StartTime.ToUniversalTime() - [System.Management.ManagementDateTimeConverter]::ToDateTime($created).ToUniversalTime()).TotalSeconds) -gt 1 -or $process.MainModule.FileName -ne [string]$expected.image) { exit 3 }
  $process.Kill()
  $process.WaitForExit(5000) | Out-Null
  if (-not $process.HasExited) { exit 4 }
} finally { $process.Dispose() }
`;
  try {
    runPowerShell(script);
    return true;
  } catch (error) {
    if (error.status === 3) throw new Error(error.stdout?.trim() || 'A identidade do processo mudou; encerramento recusado.');
    throw error;
  }
}

export class QaProcessExecution {
  #runId = randomUUID();
  #rootPid;
  #rootIdentity;
  #owned = new Map();
  #pollTimer;
  #tasksIdle = false;
  #rootExited = false;
  #cleaned = false;

  constructor(rootPid, runId = randomUUID()) {
    if (!Number.isInteger(rootPid) || rootPid <= 0) throw new Error('PID raiz QA inválido.');
    const snapshot = readWindowsProcessSnapshot();
    const root = snapshot.find((item) => item.pid === rootPid);
    if (!root || !root.createdAt || !root.image || !root.commandLine) throw new Error('A identidade completa do processo QA raiz não pôde ser confirmada.');
    this.#rootPid = rootPid;
    this.#rootIdentity = root;
    this.#runId = runId;
    this.#remember(snapshot);
    this.#pollTimer = setInterval(() => {
      try { this.#remember(readWindowsProcessSnapshot()); } catch { /* Falha de observação bloqueia limpeza; não promove identidade. */ }
    }, 500);
    this.#pollTimer.unref();
  }

  get runId() { return this.#runId; }
  get rootPid() { return this.#rootPid; }
  get rootIdentity() { return { ...this.#rootIdentity }; }
  get isClean() { return this.#cleaned; }

  dispose() {
    clearInterval(this.#pollTimer);
  }

  #remember(snapshot) {
    const processes = new Map(snapshot.map((item) => [item.pid, item]));
    for (const item of descendantProcesses(snapshot, this.#rootPid)) {
      const parent = processes.get(item.parentPid);
      this.#owned.set(processIdentityKey(item), { identity: item, parentKey: parent ? processIdentityKey(parent) : null });
    }
  }

  markTasksIdle(snapshot) {
    if (!snapshot || !Array.isArray(snapshot.activeOperations) || snapshot.activeOperations.length !== 0) return false;
    this.#tasksIdle = true;
    return true;
  }

  markRootExited(childProcess) {
    if (childProcess?.pid !== this.#rootPid || (childProcess.exitCode === null && childProcess.signalCode === null)) return false;
    this.#rootExited = true;
    this.dispose();
    try { this.#remember(readWindowsProcessSnapshot()); } catch { /* Mantém somente identidades já observadas. */ }
    return true;
  }

  terminateRootAfterIdleConfirmation() {
    if (!this.#tasksIdle) return false;
    try { return terminateExactIdentity(this.#rootIdentity); } catch { return false; }
  }

  cleanupFinalizedProcesses() {
    if (!mayCleanExecution({ rootExited: this.#rootExited, tasksIdle: this.#tasksIdle })) return { cleaned: false, reason: 'ciclo-de-vida-ou-tarefas-nao-confirmados' };
    let current;
    try { current = readWindowsProcessSnapshot(); } catch { return { cleaned: false, reason: 'inventario-indisponivel' }; }
    const currentByIdentity = new Map(current.map((item) => [processIdentityKey(item), item]));
    const trackedKeys = new Set(this.#owned.keys());
    let added = true;
    while (added) {
      added = false;
      for (const item of current) {
        if (trackedKeys.has(processIdentityKey(item)) || !item.createdAt || !item.image || !item.commandLine) continue;
        const parent = current.find((candidate) => candidate.pid === item.parentPid);
        if (!parent || !trackedKeys.has(processIdentityKey(parent))) continue;
        if (cimDateToTimestamp(item.createdAt) < cimDateToTimestamp(parent.createdAt)) continue;
        const key = processIdentityKey(item);
        this.#owned.set(key, { identity: item, parentKey: processIdentityKey(parent) });
        trackedKeys.add(key);
        added = true;
      }
    }
    const known = [...this.#owned.entries()]
      .filter(([key, record]) => record.identity.pid !== this.#rootPid && currentByIdentity.has(key))
      .map(([, record]) => record.identity)
      .sort((left, right) => right.createdAt.localeCompare(left.createdAt));
    const unresolved = [];
    for (const identity of known) {
      try {
        if (!terminateExactIdentity(identity)) unresolved.push(identity.pid);
      } catch {
        unresolved.push(identity.pid);
      }
    }
    const finalSnapshot = readWindowsProcessSnapshot();
    const remaining = finalSnapshot.filter((item) => this.#owned.has(processIdentityKey(item)));
    this.#cleaned = unresolved.length === 0 && remaining.length === 0;
    return { cleaned: this.#cleaned, runId: this.#runId, rootPid: this.#rootPid, terminated: known.length - unresolved.length, unresolved, remaining: remaining.map((item) => item.pid) };
  }
}

export async function stopTrackedQaProcess(execution, childProcess, workloadQuiescent) {
  if (!execution || !childProcess) return { cleaned: false, reason: 'rastreio-ausente' };
  if (workloadQuiescent !== true) return { cleaned: false, reason: 'tarefas-da-execucao-pai-nao-confirmadas-como-ociosas' };
  if (childProcess.exitCode === null && childProcess.signalCode === null) {
    execution.markTasksIdle({ activeOperations: [] });
    if (!execution.terminateRootAfterIdleConfirmation()) return { cleaned: false, reason: 'identidade-nao-confirmada-ou-encerramento-recusado' };
    await Promise.race([new Promise((resolve) => childProcess.once('exit', resolve)), new Promise((resolve) => setTimeout(resolve, 5_000))]);
  }
  if (!execution.markRootExited(childProcess)) return { cleaned: false, reason: 'processo-raiz-ainda-ativo' };
  return execution.cleanupFinalizedProcesses();
}
