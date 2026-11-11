import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  appPaths,
  buildPersonalConfiguration,
  compareSessionInventories,
  confirmsPersonalRuntime,
  copyTreeVerified,
  normalizeSessionInventory,
  verifySnapshotObjectCopies,
} from './migrate-opencode-v2.mjs';

const fixtures = new Set();

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'normandy-opencode-v2-migration-'));
  fixtures.add(directory);
  return directory;
}

afterEach(async () => {
  await Promise.all([...fixtures].map((fixture) => rm(fixture, { recursive: true, force: true })));
  fixtures.clear();
});

describe('offline OpenCode v2 migration primitives', () => {
  it('lê a origem antiga e ativa perfis no identificador isolado do Desktop 2', () => {
    const paths = appPaths({
      USERPROFILE: 'C:/sandbox/user', LOCALAPPDATA: 'C:/sandbox/local', APPDATA: 'C:/sandbox/roaming',
      NORMANDY_SOURCE_APP_IDENTIFIER: 'com.normandy.desktop',
      NORMANDY_TARGET_APP_IDENTIFIER: 'com.normandy.desktop2',
    });

    expect(paths.personalDataSource).toBe(join('C:/sandbox/local', 'com.normandy.desktop', 'opencode-personal', 'data', 'opencode'));
    expect(paths.personalityFile).toBe(join('C:/sandbox/roaming', 'com.normandy.desktop', 'PERSONALITY.md'));
    expect(paths.targetPersonalityFile).toBe(join('C:/sandbox/roaming', 'com.normandy.desktop2', 'PERSONALITY.md'));
    expect(paths.targetPersonalWorkspace).toBe(join('C:/sandbox/local', 'com.normandy.desktop2', 'opencode-personal', 'workspace'));
    expect(paths.v2Root).toBe(join('C:/sandbox/local', 'com.normandy.desktop2', 'opencode-v2.2.5'));
  });

  it('copies a synthetic source tree byte-for-byte and reports inventory only', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    await mkdir(join(source, 'nested'), { recursive: true });
    await writeFile(join(source, 'nested', 'fixture.db'), Buffer.from([0, 1, 2, 3, 255]));
    await writeFile(join(source, 'auth.json'), '{"fixture":"never emit its contents"}');

    const inventory = await copyTreeVerified(source, target);

    expect(inventory.files).toBe(2);
    expect(inventory.bytes).toBe(5 + Buffer.byteLength('{"fixture":"never emit its contents"}'));
    expect(inventory.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(await readFile(join(target, 'nested', 'fixture.db'))).toEqual(Buffer.from([0, 1, 2, 3, 255]));
    expect(await readFile(join(target, 'auth.json'), 'utf8')).toBe('{"fixture":"never emit its contents"}');
  });

  it('requires the previously missing snapshot object in both source and verified copy', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    const objectPath = join('snapshot', 'fixture', 'objects', '03', 'content-object');
    await mkdir(join(source, 'snapshot', 'fixture', 'objects', '03'), { recursive: true });
    await writeFile(join(source, objectPath), 'snapshot-content');
    await mkdir(target);

    await expect(verifySnapshotObjectCopies(source, target, objectPath)).rejects.toThrow('na cópia');
    await copyTreeVerified(source, target);
    await expect(verifySnapshotObjectCopies(source, target, objectPath)).resolves.toMatch(/^[a-f0-9]{64}$/u);
    await expect(verifySnapshotObjectCopies(source, target, '../outside')).rejects.toThrow('relativo');
  });

  it('refuses to merge into a nonempty destination and preserves existing bytes', async () => {
    const root = await temporaryDirectory();
    const source = join(root, 'source');
    const target = join(root, 'target');
    await mkdir(source);
    await mkdir(target);
    await writeFile(join(source, 'v1.db'), 'source-copy');
    await writeFile(join(target, 'keep.db'), 'existing-v2-data');

    await expect(copyTreeVerified(source, target)).rejects.toThrow('diretório regular vazio');
    expect(await readFile(join(target, 'keep.db'), 'utf8')).toBe('existing-v2-data');
    expect(await readFile(join(source, 'v1.db'), 'utf8')).toBe('source-copy');
  });

  it('requires a complete unique session inventory and detects missing or relocated sessions', () => {
    const before = normalizeSessionInventory([
      { id: 'ses_b', directory: 'C:/Users/example/workspace' },
      { id: 'ses_a', directory: 'C:/Users/example/workspace' },
    ], 'fixture v1');
    const after = normalizeSessionInventory([
      { id: 'ses_a', location: { directory: 'C:\\Users\\example\\workspace' } },
      { id: 'ses_b', location: { directory: 'C:\\Users\\example\\workspace' } },
    ], 'fixture v2');

    expect(compareSessionInventories(before, after, 'fixture', { preserveDirectories: true })).toMatchObject({
      count: 2, identical: true, directoriesVerified: true,
    });
    expect(() => normalizeSessionInventory([{ id: 'ses_a', directory: 'C:/work' }], 'fixture', true))
      .toThrow('resultado incompleto');
    expect(() => compareSessionInventories(before, normalizeSessionInventory([
      { id: 'ses_a', directory: 'C:/Users/example/workspace' },
    ], 'fixture'), 'fixture')).toThrow('1 ID(s) ausente(s)');
    expect(() => compareSessionInventories(before, after, 'fixture', { requiredDirectory: 'C:/Desktop2/workspace' }))
      .toThrow('2 diretório(s) de sessão divergente(s)');
    expect(() => normalizeSessionInventory([
      { id: 'ses_a', directory: 'C:/work' },
      { id: 'ses_a', directory: 'C:/work' },
    ], 'fixture')).toThrow('IDs duplicados');
  });

  it('keeps personal config isolated and explicitly denies every tool by default', () => {
    const config = buildPersonalConfiguration('C:/roaming/Normandy/PERSONALITY.md');
    expect(config.instructions).toEqual(['C:/roaming/Normandy/PERSONALITY.md']);
    expect(config.plugins).toEqual([]);
    expect(config.mcp.servers).toEqual({});
    expect(config.default_agent).toBe('normandy-personal');
    expect(config.permissions).toEqual([{ action: '*', resource: '*', effect: 'deny' }]);
    expect(config.agents['normandy-personal'].permissions).toEqual(config.permissions);
  });

  it('validates loaded instructions and ordered OpenCode v2 permissions', () => {
    const personality = 'C:/roaming/Normandy/PERSONALITY.md';
    const response = {
      data: [{ type: 'document', path: 'C:/fixture/opencode.json' }],
    };
    const effectiveConfig = { instructions: [personality] };
    const agents = { data: [{
      id: 'normandy-personal',
      mode: 'primary',
      permissions: [
        { action: '*', resource: '*', effect: 'allow' },
        { action: '*', resource: '*', effect: 'deny' },
      ],
    }] };

    expect(confirmsPersonalRuntime(response, agents, personality, effectiveConfig, 'C:/fixture/opencode.json')).toBe(true);
    expect(confirmsPersonalRuntime(response, {
      data: [{ ...agents.data[0], permissions: [
        { action: '*', resource: '*', effect: 'deny' },
        { action: 'shell', resource: '*', effect: 'allow' },
      ] }],
    }, personality, effectiveConfig, 'C:/fixture/opencode.json')).toBe(false);
    expect(confirmsPersonalRuntime({
      data: [{ type: 'document', path: 'C:/fixture/opencode.json' }],
    }, agents, personality, { instructions: ['C:/other/PERSONALITY.md'] }, 'C:/fixture/opencode.json')).toBe(false);
    expect(confirmsPersonalRuntime({ data: [] }, agents, personality, effectiveConfig, 'C:/fixture/opencode.json')).toBe(false);
  });

});
