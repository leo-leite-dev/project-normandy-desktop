import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import process from 'node:process';
import {
  descendantProcesses,
  mayCleanExecution,
  processIdentityKey,
  QaProcessExecution,
  readTaskSnapshotWithinTimeout,
  readWindowsProcessSnapshot,
  stopTrackedQaProcess,
} from './qa-process-lifecycle.mjs';

const fakeRoot = { pid: 100, parentPid: 1, createdAt: '20261129120000.000000+000', image: 'C:\\qa\\node.exe', commandLine: 'node qa.js' };
const fakeChild = { pid: 101, parentPid: 100, createdAt: '20261129120001.000000+000', image: 'C:\\qa\\node.exe', commandLine: 'node child.js' };
const reusedPid = { pid: 102, parentPid: 100, createdAt: '20261129115900.000000+000', image: 'C:\\other\\app.exe', commandLine: 'legitimate app' };
const unrelated = { pid: 103, parentPid: 1, createdAt: '20261129120002.000000+000', image: fakeChild.image, commandLine: fakeChild.commandLine };
assert.deepEqual(descendantProcesses([fakeRoot, fakeChild, reusedPid, unrelated], fakeRoot.pid).map((item) => item.pid), [100, 101]);
assert.equal(mayCleanExecution({ rootExited: false, tasksIdle: true }), false);
assert.equal(mayCleanExecution({ rootExited: true, tasksIdle: false }), false);
assert.equal(mayCleanExecution({ rootExited: true, tasksIdle: true }), true);
console.log('PASS: ownership graph, PID reuse rejection, and lifecycle gates.');

const rejectedIpc = await readTaskSnapshotWithinTimeout(() => Promise.reject(new Error('fixture IPC failure')), 100);
const timedOutIpc = await readTaskSnapshotWithinTimeout(() => new Promise(() => undefined), 25);
const malformedIpc = await readTaskSnapshotWithinTimeout(() => Promise.resolve({ operations: [] }), 100);
assert.equal(rejectedIpc, null, 'IPC rejection must fail closed.');
assert.equal(timedOutIpc, null, 'IPC timeout must fail closed.');
assert.equal(malformedIpc, null, 'Malformed IPC data must fail closed.');
console.log('PASS: IPC rejection, timeout, and malformed response do not confirm idle.');

if (process.platform !== 'win32') {
  console.log('SKIP: process identity integration requires Windows.');
} else {
  const marker = process.env.NORMANDY_QA_PROCESS_TEST_RUN || randomUUID();
  assert.match(marker, /^[0-9a-f-]{36}$/i, 'PowerShell harness must provide a unique UUID RunId.');
  const runIdArgumentIndex = process.argv.indexOf('--run-id');
  const runIdArgument = runIdArgumentIndex >= 0 ? process.argv[runIdArgumentIndex + 1] : null;
  if (runIdArgument !== null) assert.equal(runIdArgument, marker, 'PowerShell RunId argument/environment differ.');
  const testHarnessIdentity = readWindowsProcessSnapshot().find((item) => item.pid === process.pid);
  assert.ok(testHarnessIdentity?.createdAt && testHarnessIdentity.image && testHarnessIdentity.commandLine,
    'Could not capture this test controller process identity.');
  assert.equal(testHarnessIdentity.image.toLowerCase(), process.execPath.toLowerCase(), 'Test controller image does not match the Node runtime.');
  const testHarnessIdentityKey = processIdentityKey(testHarnessIdentity);
  const rootScript = `const {spawn}=require('node:child_process');const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)','${marker}'],{stdio:'ignore',windowsHide:true,detached:true});console.log(child.pid);setInterval(()=>{},1000);`;
  const rootProcess = spawn(process.execPath, ['-e', rootScript], { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const sentinelProcess = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', marker], { stdio: 'ignore', windowsHide: true });
  const execution = new QaProcessExecution(rootProcess.pid, marker);
  const sentinelExecution = new QaProcessExecution(sentinelProcess.pid, `${marker}-sentinel`);
  let descendantPid = null;
  rootProcess.stdout.setEncoding('utf8');
  rootProcess.stdout.on('data', (data) => { descendantPid = Number(data.trim()); });

  try {
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    assert.ok(Number.isInteger(descendantPid) && descendantPid > 0, 'QA fixture did not start its descendant.');

    assert.equal(execution.markTasksIdle(null), false, 'Missing IPC result must not mark tasks idle.');
    assert.equal(execution.markTasksIdle(rejectedIpc), false, 'Rejected IPC must not mark tasks idle.');
    assert.equal(execution.markTasksIdle(timedOutIpc), false, 'Timed-out IPC must not mark tasks idle.');
    assert.equal(execution.markTasksIdle(malformedIpc), false, 'Malformed IPC must not mark tasks idle.');
    assert.equal(execution.markTasksIdle({ activeOperations: [{ operationId: 'active-fixture-task' }] }), false, 'Active task must block cleanup.');
    assert.equal(execution.terminateRootAfterIdleConfirmation(), false, 'QA root must remain alive while task state is uncertain/active.');
    assert.equal(rootProcess.exitCode, null);
    assert.equal(sentinelProcess.exitCode, null);
    console.log('PASS: active task and IPC failure/timeout preserve the QA fixture and sentinel.');

    assert.equal(execution.markTasksIdle({ activeOperations: [] }), true);
    assert.equal(execution.terminateRootAfterIdleConfirmation(), true, 'Validated QA root identity was not terminated.');
    if (rootProcess.exitCode === null && rootProcess.signalCode === null) {
      await Promise.race([once(rootProcess, 'exit'), new Promise((resolve) => setTimeout(resolve, 5_000))]);
    }
    assert.equal(execution.markRootExited(rootProcess), true, 'QA root exit was not observed.');
    const cleanup = execution.cleanupFinalizedProcesses();
    assert.equal(cleanup.cleaned, true, JSON.stringify(cleanup));
    assert.ok(cleanup.terminated >= 1, 'The owned orphan fixture descendant was not removed.');
    assert.equal(sentinelProcess.exitCode, null, 'The unrelated sentinel was terminated by QA tree cleanup.');
    console.log(`PASS: idle RunId=${marker} cleaned owned PID ${descendantPid}; sentinel PID ${sentinelProcess.pid} remained alive.`);

    const sentinelCleanup = await stopTrackedQaProcess(sentinelExecution, sentinelProcess, true);
    assert.equal(sentinelCleanup.cleaned, true, JSON.stringify(sentinelCleanup));
    assert.ok(sentinelProcess.exitCode !== null || sentinelProcess.signalCode !== null, 'Sentinel fixture was not cleaned by its own identity.');
    console.log('PASS: sentinel was stopped only through its separately tracked fixture identity.');
  } finally {
    if (rootProcess.exitCode === null && rootProcess.signalCode === null) {
      if (execution.markTasksIdle({ activeOperations: [] }) && execution.terminateRootAfterIdleConfirmation()) {
        if (rootProcess.exitCode === null && rootProcess.signalCode === null) {
          await Promise.race([once(rootProcess, 'exit'), new Promise((resolve) => setTimeout(resolve, 5_000))]);
        }
      }
    }
    if (execution.markRootExited(rootProcess)) execution.cleanupFinalizedProcesses();
    if (sentinelProcess.exitCode === null) await stopTrackedQaProcess(sentinelExecution, sentinelProcess, true);
  }

  const leftovers = readWindowsProcessSnapshot().filter((item) => item.image.toLowerCase() === process.execPath.toLowerCase()
    && item.commandLine.includes(marker) && processIdentityKey(item) !== testHarnessIdentityKey);
  assert.deepEqual(leftovers.map((item) => item.pid), [], `Fixture process(es) leaked for RunId ${marker}.`);
  console.log(`PASS: zero fixture processes remain for RunId=${marker}; test controller PID ${testHarnessIdentity.pid} excluded by its complete identity.`);
}
