import { link, lstat, mkdtemp, mkdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  compareMeasurements, inventoryTargetDirectory, measurePhysicalDirectory,
} from './report-tauri-targets.mjs';

const roots = [];

async function fixtureRoot() {
  const root = await mkdtemp(join(tmpdir(), 'normandy-target-report-'));
  roots.push(root);
  return root;
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

describe('inventário de targets Tauri', () => {
  it('preserva os alvos canônicos e dados de contrato e estima apenas o build temporário antigo', async () => {
    const root = await fixtureRoot();
    const old = join(root, 'validation-studio3d');
    await mkdir(join(root, 'debug'), { recursive: true });
    await mkdir(join(root, 'release'), { recursive: true });
    await mkdir(join(root, 'opencode-contract-profile-123', 'data', 'opencode'), { recursive: true });
    await mkdir(join(old, 'release', 'bundle', 'nsis'), { recursive: true });
    await mkdir(join(old, 'release', 'data', 'opencode'), { recursive: true });
    await writeFile(join(old, 'release', 'deps.lib'), Buffer.alloc(100));
    await writeFile(join(old, 'release', 'normandy-desktop.exe'), Buffer.alloc(20));
    await writeFile(join(old, 'release', 'bundle', 'nsis', 'setup.exe'), Buffer.alloc(30));
    await writeFile(join(old, 'release', 'data', 'opencode', 'history.db'), Buffer.alloc(40));
    const oldTime = new Date('2025-01-01T00:00:00.000Z');
    await utimes(join(old, 'release', 'deps.lib'), oldTime, oldTime);
    await utimes(join(old, 'release', 'normandy-desktop.exe'), oldTime, oldTime);
    await utimes(join(old, 'release', 'bundle', 'nsis', 'setup.exe'), oldTime, oldTime);
    await utimes(join(old, 'release', 'data', 'opencode', 'history.db'), oldTime, oldTime);

    const report = await inventoryTargetDirectory(root, { now: Date.parse('2025-02-01T00:00:00.000Z'), staleDays: 14 });

    expect(report.retained).toEqual(['debug', 'opencode-contract-profile-123', 'release']);
    expect(report.candidates).toHaveLength(1);
    expect(report.candidates[0]).toMatchObject({
      name: 'validation-studio3d', stale: true, logicalBytes: 190, recoverableLogicalBytes: 100,
    });
  });

  it('estima blocos físicos e conta um hardlink apenas uma vez', async () => {
    const root = await fixtureRoot();
    const original = join(root, 'artifact.lib');
    const alias = join(root, 'artifact-copy.lib');
    await writeFile(original, Buffer.alloc(8192));
    await link(original, alias);

    const measured = await measurePhysicalDirectory(root);
    const file = await lstat(original, { bigint: true });
    const expectedAllocated = Number(file.blocks > 0n ? file.blocks * 512n : file.size);

    expect(measured.fileCount).toBe(2);
    expect(measured.uniqueFiles).toBe(1);
    expect(measured.hardlinkAliases).toBe(1);
    expect(measured.physicalAllocatedBytes).toBe(expectedAllocated);
    expect(measured.logicalBytes).toBe(Number(file.size * 2n));
  });

  it('não marca como antigo um perfil com atividade recente e rejeita prazos inválidos', async () => {
    const root = await fixtureRoot();
    const profile = join(root, 'layout-review');
    await mkdir(profile);
    await writeFile(join(profile, 'artifact.lib'), 'recent');

    const report = await inventoryTargetDirectory(root, { now: Date.now(), staleDays: 30 });

    expect(report.candidates[0]?.stale).toBe(false);
    await expect(inventoryTargetDirectory(root, { staleDays: 0 })).rejects.toThrow(/entre 1 e 3650/);
  });

  it('sinaliza crescimento e queda de espaço livre além dos limites recebidos', () => {
    const gib = 1024 ** 3;
    const baseline = {
      targetPhysicalBytes: 10 * gib,
      databasePhysicalBytes: 10 * gib,
      targetDiskFreeBytes: 100 * gib,
      databaseDiskFreeBytes: 200 * gib,
    };
    const current = {
      targetPhysicalBytes: 13 * gib,
      databasePhysicalBytes: 10 * gib + 600 * 1024 ** 2,
      targetDiskFreeBytes: 94 * gib,
      databaseDiskFreeBytes: 196 * gib,
    };

    const result = compareMeasurements(current, baseline, {
      targetGrowthBytes: 2 * gib,
      databaseGrowthBytes: 0.5 * gib,
      diskFreeDropBytes: 5 * gib,
    });

    expect(result.alerts.map((alert) => alert.key)).toEqual([
      'targetPhysicalBytes', 'databasePhysicalBytes', 'targetDiskFreeBytes',
    ]);
  });
});
