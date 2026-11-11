import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { executeMigration } from './migrate-opencode-v2.mjs';

const root = await mkdtemp(join(tmpdir(), 'normandy-opencode-v2-validation-'));
const profile = join(root, 'user');
const local = join(profile, 'local');
const roaming = join(profile, 'roaming');
const fixturePaths = [
  join(profile, '.config', 'opencode'),
  join(profile, '.local', 'share', 'opencode'),
  join(local, 'com.normandy.desktop', 'opencode-personal', 'data', 'opencode'),
  join(local, 'com.normandy.desktop', 'opencode-personal', 'workspace'),
  join(roaming, 'com.normandy.desktop'),
];

try {
  await Promise.all(fixturePaths.map((path) => mkdir(path, { recursive: true })));
  await writeFile(join(roaming, 'com.normandy.desktop', 'PERSONALITY.md'), 'Fixture temporária de validação.\n');
  await writeFile(join(profile, '.config', 'opencode', 'opencode.json'), '{}\n');
  await writeFile(join(profile, '.local', 'share', 'opencode', 'fixture.db'), 'temporary-only');
  await writeFile(join(local, 'com.normandy.desktop', 'opencode-personal', 'data', 'opencode', 'fixture.db'), 'temporary-only');

  const environment = {
    ...process.env,
    USERPROFILE: profile,
    LOCALAPPDATA: local,
    APPDATA: roaming,
  };
  const result = await executeMigration({
    environment,
    isolatedValidation: true,
    skipLegacySessionInventory: true,
    executable: resolve('.opencode-v2.2.5/opencode.exe'),
  });
  console.log(JSON.stringify({
    result,
    temporaryRoot: root,
    realUserDataTouched: false,
  }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
