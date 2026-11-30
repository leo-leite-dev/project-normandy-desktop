export interface Model3DAssetInput {
  filename: string;
  mime: string;
  dataUrl: string;
  assetId?: string;
}

const MAX_MODEL_BYTES = 64 * 1024 * 1024;

export function decodeModelAssetDataUrl(input: Model3DAssetInput): ArrayBuffer {
  const expectedMime = input.filename.toLocaleLowerCase().endsWith('.glb') ? 'model/gltf-binary'
    : input.filename.toLocaleLowerCase().endsWith('.gltf') ? 'model/gltf+json' : null;
  if (!expectedMime || input.mime !== expectedMime || !input.dataUrl.startsWith(`data:${expectedMime};base64,`)) {
    throw new Error('O arquivo selecionado não é um GLB/GLTF válido da biblioteca pessoal.');
  }
  const comma = input.dataUrl.indexOf(',');
  if (comma < 0) throw new Error('Os bytes do modelo 3D estão malformados.');
  let binary: string;
  try { binary = atob(input.dataUrl.slice(comma + 1)); }
  catch { throw new Error('Os bytes Base64 do modelo 3D estão malformados.'); }
  if (!binary.length || binary.length > MAX_MODEL_BYTES) throw new Error('O modelo 3D está vazio ou excede o limite de visualização de 64 MiB.');
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  if (expectedMime === 'model/gltf-binary' && (bytes.byteLength < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== 'glTF')) {
    throw new Error('O cabeçalho do arquivo GLB não é válido.');
  }
  if (expectedMime === 'model/gltf+json') {
    let document: unknown;
    try { document = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
    catch { throw new Error('O documento GLTF não contém JSON UTF-8 válido.'); }
    if (!document || typeof document !== 'object' || Array.isArray(document)) throw new Error('O documento GLTF está malformado.');
    const source = document as { buffers?: Array<{ uri?: unknown }>; images?: Array<{ uri?: unknown }> };
    const externalUris = [...(source.buffers ?? []), ...(source.images ?? [])]
      .map((resource) => resource.uri)
      .filter((uri): uri is string => typeof uri === 'string' && !uri.startsWith('data:'));
    if (externalUris.length > 0) throw new Error('Este GLTF referencia arquivos externos. Para manter o escopo local e verificável, importe um GLB autocontido ou um GLTF com recursos data URI.');
  }
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}
