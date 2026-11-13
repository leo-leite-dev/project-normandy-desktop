// @vitest-environment jsdom
import { expect, it } from 'vitest';
import { prepareProjectAssetFiles, projectAssetCategoryForMime, projectAssetFileAccept, projectAssetFileType } from './asset-files';

function testFile(name: string, mime: string, bytes: Uint8Array): File {
  const file = new File([bytes], name, { type: mime });
  Object.defineProperty(file, 'arrayBuffer', { value: async () => bytes.slice().buffer });
  return file;
}

it('classifica formatos por extensão e preserva os bytes distintos de imagem e áudio', async () => {
  expect(projectAssetFileType('MÚSICA.MP3')?.mime).toBe('audio/mpeg');
  expect(projectAssetCategoryForMime('model/gltf-binary', 'scene.glb')).toBe('models');
  expect(projectAssetCategoryForMime('video/mp4', 'movie.mp4')).toBe('video');
  expect(projectAssetCategoryForMime('application/pdf', 'manual.pdf')).toBe('documents');
  expect(projectAssetCategoryForMime('text/csv', 'rows.csv')).toBe('data');
  expect(projectAssetCategoryForMime('application/octet-stream', 'raw.bin')).toBe('other');
  expect(projectAssetFileType('installer.exe')).toBeNull();

  const image = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]);
  const audio = new Uint8Array([0x52, 0x49, 0x46, 0x46, 1, 2, 3, 4, 0x57, 0x41, 0x56, 0x45]);
  const [preparedImage, preparedAudio] = await prepareProjectAssetFiles([
    testFile('actual.png', 'image/png', image),
    testFile('sound.wav', 'audio/wav', audio),
  ]);

  expect(preparedImage).toMatchObject({ filename: 'actual.png', mime: 'image/png', size: image.length, role: null, usage: 'exact_asset' });
  expect(preparedAudio).toMatchObject({ filename: 'sound.wav', mime: 'audio/wav', size: audio.length, role: null, usage: 'exact_asset' });
  expect(preparedImage?.dataUrl).toBe(`data:image/png;base64,${btoa(String.fromCharCode(...image))}`);
  expect(preparedAudio?.dataUrl).toBe(`data:audio/wav;base64,${btoa(String.fromCharCode(...audio))}`);
  expect(preparedImage?.dataUrl).not.toBe(preparedAudio?.dataUrl);
});

it('aplica os limites específicos sem instalar, extrair ou executar arquivos', async () => {
  const empty = new Uint8Array();
  await expect(prepareProjectAssetFiles([testFile('bad.exe', 'application/x-msdownload', new Uint8Array([1]))]))
    .rejects.toThrow(/Formato não suportado/);
  await expect(prepareProjectAssetFiles([testFile('empty.wav', 'audio/wav', empty)]))
    .rejects.toThrow(/excede o limite|vazio/);
  const oversizePng = new Uint8Array(5 * 1024 * 1024 + 1);
  await expect(prepareProjectAssetFiles([testFile('large.png', 'image/png', oversizePng)]))
    .rejects.toThrow(/limite/);
});

it('limita a seleção do Estúdio 3D a imagens e modelos 3D', () => {
  const accept = projectAssetFileAccept(['images', 'models']);
  expect(accept).toContain('.png');
  expect(accept).toContain('.glb');
  expect(accept).toContain('.gltf');
  expect(accept).not.toContain('.wav');
  expect(accept).not.toContain('.pdf');
});
