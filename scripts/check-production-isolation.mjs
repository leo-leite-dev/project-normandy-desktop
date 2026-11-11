import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const assets = join(root, 'dist', 'assets');
const bundles = (await readdir(assets)).filter((file) => file.endsWith('.js'));
if (bundles.length === 0) throw new Error('Nenhum bundle JS de produção foi encontrado em dist/assets.');

const forbiddenMarkers = [
  'visual-test',
  'report-dialog=1',
  'visual-test-only-ai-response',
  'MENSAGEM FICTÍCIA DE TESTE VISUAL',
  'PRÉVIA ISOLADA',
  'TESTE VISUAL —',
  'native-test-project',
];

for (const bundle of bundles) {
  const content = await readFile(join(assets, bundle), 'utf8');
  const leaked = forbiddenMarkers.filter((marker) => content.includes(marker));
  if (leaked.length) {
    throw new Error(`Marcadores do modo visual de teste encontrados em ${bundle}: ${leaked.join(', ')}`);
  }
}

console.log(`Isolamento de produção verificado em ${bundles.length} bundle(s): nenhum marcador ou dado fictício de teste foi incluído.`);
