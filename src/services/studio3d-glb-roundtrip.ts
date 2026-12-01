import { Group, InstancedMesh, Material, Mesh, MeshPhysicalMaterial, MeshStandardMaterial, SkinnedMesh, Texture } from 'three';
import type { Object3D } from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import type {
  Studio3DComponentDefinition, Studio3DGeometryNodeBinding, Studio3DMechanicalPreparation,
} from '../types';
import { validateStudio3DComponentBindings, validateStudio3DComponentDefinitions, validateStudio3DMechanicalPreparation } from './studio3d-asset-contracts';
import { buildStudio3DComponentHierarchy, inspectStudio3DGeometryNodes } from './studio3d-components';

export const STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY = 'normandyStudio3dRoundTripV1';
const SOURCE_NODE_ID_KEY = 'normandyStudio3dSourceNodeId';
const EXPORT_WRAPPER_KEY = 'normandyStudio3dExportWrapper';
const MAX_ROUNDTRIP_GLB_BYTES = 32 * 1024 * 1024;
const MAX_ROUNDTRIP_NODES = 20_000;
const MAX_GEOMETRY_VALUES = 40_000_000;
const MAX_TEXTURE_PIXELS_TO_COMPARE = 32_000_000;
const MAX_TEXTURE_PIXELS_PER_IMAGE = 8_000_000;
const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;

interface GlbChunk {
  type: number;
  data: Uint8Array;
}

interface RawGlbDocument {
  json: Record<string, unknown>;
  chunks: GlbChunk[];
}

interface Studio3DSourceNodeState {
  id: string;
  parentNodeId: string | null;
  siblingIndex: number;
  name: string;
  matrixAutoUpdate: boolean;
  matrix: number[];
  position: [number, number, number];
  quaternion: [number, number, number, number];
  scale: [number, number, number];
}

interface Studio3DGlbRoundTripMetadata {
  schemaVersion: 1;
  sourceAssetId: string;
  components: Studio3DComponentDefinition[];
  mechanicalPreparation?: Studio3DMechanicalPreparation;
  sourceNodes: Studio3DSourceNodeState[];
}

export interface Studio3DGlbRoundTripCheck {
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
}

export interface Studio3DGlbRoundTripResult {
  status: 'preserved' | 'warnings' | 'blocked';
  outputBytes: ArrayBuffer | null;
  outputAssetId: string | null;
  components: Studio3DComponentDefinition[];
  sceneNodes: Studio3DGeometryNodeBinding[];
  mechanicalPreparation: Studio3DMechanicalPreparation | null;
  checks: Studio3DGlbRoundTripCheck[];
  sourceMeshCount: number;
  outputMeshCount: number;
  sourceMaterialSignatures: number;
  outputMaterialSignatures: number;
  maxPositionDelta: number | null;
}

export interface RestoredStudio3DGlbMetadata {
  sourceAssetId: string;
  components: Studio3DComponentDefinition[];
  mechanicalPreparation: Studio3DMechanicalPreparation | null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function parseGlbDocument(bytes: Uint8Array): RawGlbDocument {
  if (bytes.length < 20 || bytes.length > MAX_ROUNDTRIP_GLB_BYTES) throw new Error('O GLB excede 32 MiB ou é pequeno demais para um cabeçalho GLB v2.');
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== 2 || view.getUint32(8, true) !== bytes.length) {
    throw new Error('O arquivo não é um GLB binário v2 íntegro.');
  }
  const chunks: GlbChunk[] = [];
  let offset = 12;
  while (offset < bytes.length) {
    if (offset + 8 > bytes.length) throw new Error('O GLB termina dentro de um cabeçalho de chunk.');
    const length = view.getUint32(offset, true);
    const type = view.getUint32(offset + 4, true);
    offset += 8;
    if (length % 4 !== 0 || offset + length > bytes.length) throw new Error('O GLB tem tamanho/alinhamento de chunk inválido.');
    chunks.push({ type, data: bytes.slice(offset, offset + length) });
    offset += length;
  }
  if (chunks.length < 1 || chunks[0]?.type !== JSON_CHUNK) throw new Error('O primeiro chunk do GLB não é JSON.');
  let json: unknown;
  try { json = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(chunks[0].data).trimEnd()); }
  catch { throw new Error('O chunk JSON do GLB está malformado.'); }
  if (!isRecord(json) || !isRecord(json.asset) || json.asset.version !== '2.0') throw new Error('O documento GLB não declara asset.version 2.0.');
  return { json, chunks };
}

function writeGlbDocument(json: Record<string, unknown>, chunks: readonly GlbChunk[]): ArrayBuffer {
  const jsonText = new TextEncoder().encode(JSON.stringify(json));
  const jsonLength = jsonText.length + ((4 - jsonText.length % 4) % 4);
  const totalLength = 12 + 8 + jsonLength + chunks.slice(1).reduce((total, chunk) => total + 8 + chunk.data.length, 0);
  if (totalLength > MAX_ROUNDTRIP_GLB_BYTES) throw new Error('O GLB exportado excede o limite de 32 MiB.');
  const bytes = new Uint8Array(totalLength);
  const view = new DataView(bytes.buffer);
  view.setUint32(0, GLB_MAGIC, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, JSON_CHUNK, true);
  bytes.set(jsonText, 20);
  bytes.fill(0x20, 20 + jsonText.length, 20 + jsonLength);
  let offset = 20 + jsonLength;
  for (const chunk of chunks.slice(1)) {
    view.setUint32(offset, chunk.data.length, true);
    view.setUint32(offset + 4, chunk.type, true);
    bytes.set(chunk.data, offset + 8);
    offset += 8 + chunk.data.length;
  }
  return bytes.buffer;
}

function parseDataUrl(dataUrl: string, expectedAssetId: string): Uint8Array {
  const prefix = 'data:model/gltf-binary;base64,';
  if (!dataUrl.startsWith(prefix) || !/^[a-f0-9]{64}$/i.test(expectedAssetId)) {
    throw new Error('A versão selecionada precisa ser um Asset GLB binário com Asset ID SHA-256 válido.');
  }
  const encoded = dataUrl.slice(prefix.length);
  if (!encoded || encoded.length > Math.ceil(MAX_ROUNDTRIP_GLB_BYTES / 3) * 4
    || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded)) {
    throw new Error('Os bytes Base64 do GLB não passaram no limite/formato.');
  }
  let binary: string;
  try { binary = atob(encoded); }
  catch { throw new Error('O payload Base64 do GLB está malformado.'); }
  const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0));
  return bytes;
}

async function sha256(bytes: BufferSource): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function validRoundTripMetadata(value: unknown): value is Studio3DGlbRoundTripMetadata {
  if (!isRecord(value) || Object.keys(value).some((key) => !['schemaVersion', 'sourceAssetId', 'components', 'mechanicalPreparation', 'sourceNodes'].includes(key))
    || value.schemaVersion !== 1 || typeof value.sourceAssetId !== 'string' || !/^[a-f0-9]{64}$/i.test(value.sourceAssetId)
    || !validateStudio3DComponentDefinitions(value.components) || !Array.isArray(value.sourceNodes)
    || value.sourceNodes.length < 1 || value.sourceNodes.length > MAX_ROUNDTRIP_NODES
    || (value.mechanicalPreparation !== undefined && !validateStudio3DMechanicalPreparation(value.mechanicalPreparation))) return false;
  const ids = new Set<string>();
  for (const node of value.sourceNodes) {
    if (!isRecord(node) || Object.keys(node).some((key) => !['id', 'parentNodeId', 'siblingIndex', 'name', 'matrixAutoUpdate', 'matrix', 'position', 'quaternion', 'scale'].includes(key))
      || typeof node.id !== 'string' || !/^node:root(?:\/\d+)*$/.test(node.id) || ids.has(node.id)
      || !(node.parentNodeId === null || (typeof node.parentNodeId === 'string' && /^node:root(?:\/\d+)*$/.test(node.parentNodeId)))
      || !Number.isSafeInteger(node.siblingIndex) || (node.siblingIndex as number) < 0 || (node.siblingIndex as number) >= MAX_ROUNDTRIP_NODES
      || typeof node.name !== 'string' || node.name.length > 1_000 || typeof node.matrixAutoUpdate !== 'boolean'
      || !Array.isArray(node.matrix) || node.matrix.length !== 16 || !node.matrix.every((entry) => typeof entry === 'number' && Number.isFinite(entry) && Math.abs(entry) <= 1_000_000)
      || !Array.isArray(node.position) || node.position.length !== 3 || !node.position.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
      || !Array.isArray(node.quaternion) || node.quaternion.length !== 4 || !node.quaternion.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
      || !Array.isArray(node.scale) || node.scale.length !== 3 || !node.scale.every((entry) => typeof entry === 'number' && Number.isFinite(entry))) return false;
    ids.add(node.id);
  }
  if (!ids.has('node:root') || value.sourceNodes.some((node) => node.parentNodeId !== null && !ids.has(node.parentNodeId))) return false;
  for (const component of value.components) {
    if (component.geometryNodeIds.some((id) => !ids.has(id))) return false;
  }
  for (const id of ids) {
    const visited = new Set<string>();
    let current: string | null = id;
    while (current) {
      if (visited.has(current)) return false;
      visited.add(current);
      current = value.sourceNodes.find((node) => node.id === current)?.parentNodeId ?? null;
    }
  }
  return true;
}

export function restoreStudio3DGlbRoundTripScene(scene: Object3D): RestoredStudio3DGlbMetadata | null {
  let raw: unknown;
  const metadataOwnerRef: { current: Object3D | null } = { current: null };
  scene.traverse((node) => {
    if (node.userData[STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY] === undefined) return;
    if (metadataOwnerRef.current) throw new Error('O GLB contém múltiplos registros de metadados P2; a reimportação foi bloqueada.');
    metadataOwnerRef.current = node;
    raw = node.userData[STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY];
  });
  const metadataOwner = metadataOwnerRef.current;
  if (raw === undefined) return null;
  if (!validRoundTripMetadata(raw)) throw new Error('O GLB contém metadados Normandy de round-trip inválidos; a hierarquia não foi alterada.');

  const objectsBySourceId = new Map<string, Object3D>();
  scene.traverse((node) => {
    const sourceNodeId: unknown = node.userData[SOURCE_NODE_ID_KEY];
    if (typeof sourceNodeId !== 'string') return;
    if (objectsBySourceId.has(sourceNodeId)) throw new Error(`O GLB contém identidade de nó duplicada: ${sourceNodeId}.`);
    objectsBySourceId.set(sourceNodeId, node);
  });
  const sourceRoot = objectsBySourceId.get('node:root');
  if (objectsBySourceId.size !== raw.sourceNodes.length || !sourceRoot || metadataOwner !== sourceRoot
    || raw.sourceNodes.some((node) => !objectsBySourceId.has(node.id))) {
    throw new Error('O GLB não contém todos os nós originais descritos nos metadados; a reimportação foi bloqueada.');
  }

  for (const node of objectsBySourceId.values()) {
    if (node !== sourceRoot) node.removeFromParent();
  }
  const rootState = raw.sourceNodes.find((node) => node.id === 'node:root');
  if (!rootState) throw new Error('Os metadados P2 não identificam a raiz original.');
  const outerSceneUserData = { ...scene.userData };
  const rootUserData = { ...sourceRoot.userData };
  if (sourceRoot !== scene) sourceRoot.removeFromParent();
  scene.clear();
  if (sourceRoot !== scene) {
    scene.name = rootState.name;
    scene.userData = { ...outerSceneUserData, ...rootUserData };
    objectsBySourceId.set('node:root', scene);
  }
  for (const nodeState of raw.sourceNodes) {
    const node = objectsBySourceId.get(nodeState.id);
    if (!node) throw new Error(`O nó ${nodeState.id} deixou de estar disponível durante a restauração.`);
    node.clear();
    node.name = nodeState.name;
    delete node.userData[SOURCE_NODE_ID_KEY];
    delete node.userData[EXPORT_WRAPPER_KEY];
    node.position.set(...nodeState.position);
    node.quaternion.set(...nodeState.quaternion).normalize();
    node.scale.set(...nodeState.scale);
    node.matrix.fromArray(nodeState.matrix);
    node.matrixAutoUpdate = nodeState.matrixAutoUpdate;
    node.matrixWorldNeedsUpdate = true;
  }
  const childrenByParent = new Map<string, Studio3DSourceNodeState[]>();
  for (const nodeState of raw.sourceNodes) {
    if (!nodeState.parentNodeId) continue;
    const siblings = childrenByParent.get(nodeState.parentNodeId) ?? [];
    siblings.push(nodeState);
    childrenByParent.set(nodeState.parentNodeId, siblings);
  }
  for (const [parentId, children] of childrenByParent) {
    const parent = objectsBySourceId.get(parentId);
    if (!parent) throw new Error(`O nó pai ${parentId} não existe nos metadados do GLB.`);
    for (const child of children.sort((left, right) => left.siblingIndex - right.siblingIndex)) {
      const object = objectsBySourceId.get(child.id);
      if (!object) throw new Error(`O nó filho ${child.id} não existe nos metadados do GLB.`);
      parent.add(object);
    }
  }
  delete scene.userData[STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY];
  scene.updateMatrixWorld(true);

  const inventory = inspectStudio3DGeometryNodes(scene);
  if (inventory.bindings.length !== raw.sourceNodes.length
    || raw.sourceNodes.some((nodeState) => !inventory.objectsById.has(nodeState.id))
    || !validateStudio3DComponentBindings(raw.components, inventory.bindings)) {
    throw new Error('A hierarquia ou os vínculos de geometria não sobreviveram à reimportação canônica.');
  }
  return {
    sourceAssetId: raw.sourceAssetId,
    components: raw.components.map(cloneComponent),
    mechanicalPreparation: raw.mechanicalPreparation ? {
      ...raw.mechanicalPreparation,
      wheelMountAssignments: { ...raw.mechanicalPreparation.wheelMountAssignments },
    } : null,
  };
}

function cloneComponent(component: Studio3DComponentDefinition): Studio3DComponentDefinition {
  return {
    ...component,
    geometryNodeIds: [...component.geometryNodeIds], materialIds: [...component.materialIds],
    geometryOrigin: [...component.geometryOrigin], position: [...component.position],
    orientationQuaternion: [...component.orientationQuaternion], scale: [...component.scale], pivot: [...component.pivot],
    movementAxis: component.movementAxis ? [...component.movementAxis] : null,
    ...(component.rigging ? { rigging: { ...component.rigging, weightGroupNames: [...component.rigging.weightGroupNames] } } : {}),
  };
}

function sourceNodeStates(inventory: ReturnType<typeof inspectStudio3DGeometryNodes>): Studio3DSourceNodeState[] {
  return inventory.bindings.map((binding) => {
    const node = inventory.objectsById.get(binding.id);
    if (!node) throw new Error(`O nó ${binding.id} não foi encontrado durante o snapshot para GLB.`);
    return {
      id: binding.id,
      parentNodeId: binding.parentNodeId,
      siblingIndex: node.parent ? node.parent.children.indexOf(node) : 0,
      name: node.name,
      matrixAutoUpdate: node.matrixAutoUpdate,
      matrix: [...node.matrix.elements],
      position: [node.position.x, node.position.y, node.position.z],
      quaternion: [node.quaternion.x, node.quaternion.y, node.quaternion.z, node.quaternion.w],
      scale: [node.scale.x, node.scale.y, node.scale.z],
    };
  });
}

function createGlbExportScene(source: Object3D): Group {
  const scene = new Group();
  scene.name = source.name;
  scene.userData = { ...source.userData };
  scene.position.copy(source.position);
  scene.quaternion.copy(source.quaternion);
  scene.scale.copy(source.scale);
  scene.matrixAutoUpdate = source.matrixAutoUpdate;
  scene.matrix.copy(source.matrix);
  for (const child of [...source.children]) scene.add(child);
  scene.updateMatrixWorld(true);
  return scene;
}

function sameNumber(left: number, right: number, tolerance = 1e-6): boolean {
  return Math.abs(left - right) <= tolerance;
}

function compareAttributes(source: Mesh, output: Mesh): { equal: boolean; maxPositionDelta: number; valuesCompared: number } {
  const sourceGeometry = source.geometry;
  const outputGeometry = output.geometry;
  const sourceAttributeNames = Object.keys(sourceGeometry.attributes).sort();
  const outputAttributeNames = Object.keys(outputGeometry.attributes).sort();
  if (JSON.stringify(sourceAttributeNames) !== JSON.stringify(outputAttributeNames)) return { equal: false, maxPositionDelta: 0, valuesCompared: 0 };
  let equal = sourceGeometry.groups.length === outputGeometry.groups.length
    && sourceGeometry.morphTargetsRelative === outputGeometry.morphTargetsRelative
    && sourceGeometry.drawRange.start === outputGeometry.drawRange.start
    && sourceGeometry.drawRange.count === outputGeometry.drawRange.count;
  let maxPositionDelta = 0;
  let valuesCompared = 0;
  for (const name of sourceAttributeNames) {
    const left = sourceGeometry.getAttribute(name);
    const right = outputGeometry.getAttribute(name);
    if (left.count !== right.count || left.itemSize !== right.itemSize || left.normalized !== right.normalized) {
      equal = false;
      continue;
    }
    valuesCompared += left.count * left.itemSize;
    for (let vertex = 0; vertex < left.count; vertex += 1) {
      for (let component = 0; component < left.itemSize; component += 1) {
        const delta = Math.abs(left.getComponent(vertex, component) - right.getComponent(vertex, component));
        if (name === 'position') maxPositionDelta = Math.max(maxPositionDelta, delta);
        if (delta > 1e-6) equal = false;
      }
    }
  }
  const sourceMorphNames = Object.keys(sourceGeometry.morphAttributes).sort() as Array<keyof typeof sourceGeometry.morphAttributes>;
  const outputMorphNames = Object.keys(outputGeometry.morphAttributes).sort() as Array<keyof typeof outputGeometry.morphAttributes>;
  if (JSON.stringify(sourceMorphNames) !== JSON.stringify(outputMorphNames)) equal = false;
  for (const name of sourceMorphNames) {
    const leftMorphs = sourceGeometry.morphAttributes[name] ?? [];
    const rightMorphs = outputGeometry.morphAttributes[name] ?? [];
    if (leftMorphs.length !== rightMorphs.length) { equal = false; continue; }
    for (let morphIndex = 0; morphIndex < leftMorphs.length; morphIndex += 1) {
      const left = leftMorphs[morphIndex]!;
      const right = rightMorphs[morphIndex]!;
      if (left.count !== right.count || left.itemSize !== right.itemSize || left.normalized !== right.normalized) { equal = false; continue; }
      valuesCompared += left.count * left.itemSize;
      for (let vertex = 0; vertex < left.count; vertex += 1) {
        for (let component = 0; component < left.itemSize; component += 1) {
          if (Math.abs(left.getComponent(vertex, component) - right.getComponent(vertex, component)) > 1e-6) equal = false;
        }
      }
    }
  }
  const leftIndex = sourceGeometry.index;
  const rightIndex = outputGeometry.index;
  if (Boolean(leftIndex) !== Boolean(rightIndex)) equal = false;
  if (leftIndex && rightIndex) {
    if (leftIndex.count !== rightIndex.count) equal = false;
    else {
      valuesCompared += leftIndex.count;
      for (let index = 0; index < leftIndex.count; index += 1) {
        if (leftIndex.getX(index) !== rightIndex.getX(index)) equal = false;
      }
    }
  }
  for (let index = 0; index < Math.min(sourceGeometry.groups.length, outputGeometry.groups.length); index += 1) {
    const a = sourceGeometry.groups[index]!;
    const b = outputGeometry.groups[index]!;
    if (a.start !== b.start || a.count !== b.count || a.materialIndex !== b.materialIndex) equal = false;
  }
  return { equal, maxPositionDelta, valuesCompared };
}

function textureSignature(texture: Texture | null): unknown {
  if (!texture) return null;
  const image = texture.image as { width?: unknown; height?: unknown } | undefined;
  return {
    name: texture.name,
    colorSpace: texture.colorSpace,
    mapping: texture.mapping,
    wrapS: texture.wrapS,
    wrapT: texture.wrapT,
    flipY: texture.flipY,
    offset: [texture.offset.x, texture.offset.y].map((value) => Number(value.toFixed(6))),
    repeat: [texture.repeat.x, texture.repeat.y].map((value) => Number(value.toFixed(6))),
    rotation: Number(texture.rotation.toFixed(6)),
    width: typeof image?.width === 'number' ? image.width : null,
    height: typeof image?.height === 'number' ? image.height : null,
  };
}

function materialSignature(material: Material): Record<string, unknown> {
  const standard = material as MeshStandardMaterial;
  const physical = material as MeshPhysicalMaterial;
  const color = standard.color;
  const emissive = standard.emissive;
  const rounded = (value: number) => Number(value.toFixed(6));
  return {
    name: material.name,
    type: material.type,
    color: color?.isColor ? color.toArray().map(rounded) : null,
    metalness: typeof standard.metalness === 'number' ? rounded(standard.metalness) : null,
    roughness: typeof standard.roughness === 'number' ? rounded(standard.roughness) : null,
    emissive: emissive?.isColor ? emissive.toArray().map(rounded) : null,
    emissiveIntensity: typeof standard.emissiveIntensity === 'number' ? rounded(standard.emissiveIntensity) : null,
    opacity: rounded(material.opacity),
    transparent: material.transparent,
    alphaTest: rounded(material.alphaTest),
    side: material.side,
    map: textureSignature(standard.map),
    normalMap: textureSignature(standard.normalMap),
    metalnessMap: textureSignature(standard.metalnessMap),
    roughnessMap: textureSignature(standard.roughnessMap),
    emissiveMap: textureSignature(standard.emissiveMap),
    aoMap: textureSignature(standard.aoMap),
    clearcoat: typeof physical.clearcoat === 'number' ? rounded(physical.clearcoat) : null,
    clearcoatRoughness: typeof physical.clearcoatRoughness === 'number' ? rounded(physical.clearcoatRoughness) : null,
    vertexColors: (material as MeshStandardMaterial).vertexColors,
    flatShading: (material as MeshStandardMaterial).flatShading,
    userData: material.userData,
  };
}

const materialTextureSlots = [
  'map', 'normalMap', 'metalnessMap', 'roughnessMap', 'emissiveMap', 'aoMap', 'alphaMap',
  'bumpMap', 'displacementMap', 'clearcoatMap', 'clearcoatNormalMap', 'clearcoatRoughnessMap',
  'sheenColorMap', 'sheenRoughnessMap', 'transmissionMap', 'thicknessMap', 'specularMap',
  'specularColorMap', 'specularIntensityMap',
] as const;

async function decodedTexturePixelsHash(texture: Texture): Promise<{ hash: string; width: number; height: number } | null> {
  if (typeof document === 'undefined') return null;
  const image = texture.image as CanvasImageSource & { width?: number; height?: number; naturalWidth?: number; naturalHeight?: number } | undefined;
  const width = image?.width ?? image?.naturalWidth ?? 0;
  const height = image?.height ?? image?.naturalHeight ?? 0;
  if (!image || !Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0
    || width * height > MAX_TEXTURE_PIXELS_PER_IMAGE) return null;
  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) return null;
    context.drawImage(image, 0, 0, width, height);
    const pixels = context.getImageData(0, 0, width, height).data;
    const hash = await sha256(new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength));
    return { hash, width, height };
  } catch {
    return null;
  }
}

async function compareTexturePixels(
  source: ReturnType<typeof inspectStudio3DGeometryNodes>,
  output: ReturnType<typeof inspectStudio3DGeometryNodes>,
  checks: Studio3DGlbRoundTripCheck[],
): Promise<void> {
  let totalPixels = 0;
  const textureHashes = new Map<Texture, Promise<{ hash: string; width: number; height: number } | null>>();
  const getHash = (texture: Texture) => {
    let hash = textureHashes.get(texture);
    if (!hash) {
      hash = decodedTexturePixelsHash(texture);
      textureHashes.set(texture, hash);
    }
    return hash;
  };
  for (const [nodeId, sourceObject] of source.objectsById) {
    const outputObject = output.objectsById.get(nodeId);
    if (!(sourceObject instanceof Mesh) || !(outputObject instanceof Mesh)) continue;
    const sourceMaterials = Array.isArray(sourceObject.material) ? sourceObject.material : [sourceObject.material];
    const outputMaterials = Array.isArray(outputObject.material) ? outputObject.material : [outputObject.material];
    for (let materialIndex = 0; materialIndex < Math.min(sourceMaterials.length, outputMaterials.length); materialIndex += 1) {
      const sourceMaterial = sourceMaterials[materialIndex]! as unknown as Record<string, unknown>;
      const outputMaterial = outputMaterials[materialIndex]! as unknown as Record<string, unknown>;
      for (const slot of materialTextureSlots) {
        const sourceTexture = sourceMaterial[slot] instanceof Texture ? sourceMaterial[slot] as Texture : null;
        const outputTexture = outputMaterial[slot] instanceof Texture ? outputMaterial[slot] as Texture : null;
        if (!sourceTexture && !outputTexture) continue;
        if (!sourceTexture || !outputTexture) {
          addFailure(checks, 'texture-binding-changed', `Slot de textura ${slot} no nó ${nodeId} mudou no round-trip.`);
          continue;
        }
        const [sourcePixels, outputPixels] = await Promise.all([getHash(sourceTexture), getHash(outputTexture)]);
        if (!sourcePixels || !outputPixels) {
          addCheck(checks, 'texture-pixels-unverified', 'warning', `Pixels da textura ${slot} no nó ${nodeId} não puderam ser comparados; nenhuma perda visual será presumida como preservada.`);
          continue;
        }
        totalPixels += sourcePixels.width * sourcePixels.height + outputPixels.width * outputPixels.height;
        if (totalPixels > MAX_TEXTURE_PIXELS_TO_COMPARE) {
          addCheck(checks, 'texture-comparison-limit', 'warning', 'A comparação de pixels excede 32 milhões de pixels; a preservação integral das texturas não foi certificada.');
          return;
        }
        if (sourcePixels.hash !== outputPixels.hash || sourcePixels.width !== outputPixels.width || sourcePixels.height !== outputPixels.height) {
          addFailure(checks, 'texture-pixels-changed', `Pixels/dimensões da textura ${slot} no nó ${nodeId} mudaram no round-trip.`);
        }
      }
    }
  }
}

function sourceComparableUserData(object: Object3D): Record<string, unknown> {
  const userData: Record<string, unknown> = { ...object.userData };
  delete userData[SOURCE_NODE_ID_KEY];
  delete userData[EXPORT_WRAPPER_KEY];
  delete userData[STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY];
  if (userData.name === 'AuxScene') delete userData.name;
  return userData;
}

function meshMaterials(mesh: Mesh): Record<string, unknown>[] {
  const materials = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return materials.map(materialSignature);
}

function record(value: unknown): Record<string, unknown> | null {
  return isRecord(value) ? value : null;
}

function gltfStringSet(document: Record<string, unknown>, key: 'extensionsUsed' | 'extensionsRequired'): string[] {
  const value: unknown = document[key];
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is string => typeof entry === 'string');
}

function validateGlbEmbeddedResources(document: Record<string, unknown>): void {
  for (const key of ['buffers', 'images'] as const) {
    const resources: unknown = document[key];
    if (!Array.isArray(resources)) continue;
    for (const resource of resources) {
      const uri: unknown = record(resource)?.uri;
      if (typeof uri === 'string' && !uri.startsWith('data:')) {
        throw new Error(`Round-trip bloqueado: o GLB referencia recurso externo (${key}); nenhuma URL/caminho será acessado.`);
      }
    }
  }
}

function addCheck(checks: Studio3DGlbRoundTripCheck[], code: string, severity: Studio3DGlbRoundTripCheck['severity'], message: string): void {
  checks.push({ code, severity, message });
}

function numericRecordEqual(left: unknown, right: unknown, tolerance = 1e-6): boolean {
  if (typeof left === 'number' && typeof right === 'number') return sameNumber(left, right, tolerance);
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => numericRecordEqual(value, right[index], tolerance));
  }
  const leftRecord = record(left);
  const rightRecord = record(right);
  if (leftRecord && rightRecord) {
    const leftKeys = Object.keys(leftRecord).sort();
    const rightKeys = Object.keys(rightRecord).sort();
    return JSON.stringify(leftKeys) === JSON.stringify(rightKeys)
      && leftKeys.every((key) => numericRecordEqual(leftRecord[key], rightRecord[key], tolerance));
  }
  return false;
}

function makeSourceMetadata(
  sourceAssetId: string,
  components: readonly Studio3DComponentDefinition[],
  mechanicalPreparation: Studio3DMechanicalPreparation | undefined,
  inventory: ReturnType<typeof inspectStudio3DGeometryNodes>,
): Studio3DGlbRoundTripMetadata {
  return {
    schemaVersion: 1,
    sourceAssetId,
    components: components.map(cloneComponent),
    ...(mechanicalPreparation ? {
      mechanicalPreparation: {
        ...mechanicalPreparation,
        wheelMountAssignments: { ...mechanicalPreparation.wheelMountAssignments },
      },
    } : {}),
    sourceNodes: sourceNodeStates(inventory),
  };
}

function addFailure(checks: Studio3DGlbRoundTripCheck[], code: string, message: string): void {
  addCheck(checks, code, 'error', message);
}

function roundTripStatus(checks: readonly Studio3DGlbRoundTripCheck[]): Studio3DGlbRoundTripResult['status'] {
  if (checks.some((check) => check.severity === 'error')) return 'blocked';
  if (checks.some((check) => check.severity === 'warning')) return 'warnings';
  return 'preserved';
}

function roundTripResult(
  checks: Studio3DGlbRoundTripCheck[],
  overrides: Partial<Studio3DGlbRoundTripResult> = {},
): Studio3DGlbRoundTripResult {
  return {
    status: roundTripStatus(checks),
    outputBytes: null,
    outputAssetId: null,
    components: [],
    sceneNodes: [],
    mechanicalPreparation: null,
    checks,
    sourceMeshCount: 0,
    outputMeshCount: 0,
    sourceMaterialSignatures: 0,
    outputMaterialSignatures: 0,
    maxPositionDelta: null,
    ...overrides,
  };
}

function collectMaterialSignatures(inventory: ReturnType<typeof inspectStudio3DGeometryNodes>): Map<string, Record<string, unknown>[]> {
  const result = new Map<string, Record<string, unknown>[]>();
  for (const [nodeId, object] of inventory.objectsById) {
    if (object instanceof Mesh) result.set(nodeId, meshMaterials(object));
  }
  return result;
}

function compareNodeInventories(
  source: ReturnType<typeof inspectStudio3DGeometryNodes>,
  roundTrip: ReturnType<typeof inspectStudio3DGeometryNodes>,
  checks: Studio3DGlbRoundTripCheck[],
): number | null {
  let maxPositionDelta = 0;
  if (source.bindings.length !== roundTrip.bindings.length) {
    addFailure(checks, 'node-count', `A contagem de nós mudou de ${source.bindings.length} para ${roundTrip.bindings.length}.`);
    return null;
  }
  const sourceById = new Map(source.bindings.map((node) => [node.id, node]));
  for (const node of roundTrip.bindings) {
    const before = sourceById.get(node.id);
    if (!before) {
      addFailure(checks, 'node-identity', `O nó ${node.id} não sobreviveu ao round-trip.`);
      continue;
    }
    if (before.name !== node.name || before.parentNodeId !== node.parentNodeId || before.assignable !== node.assignable) {
      addFailure(checks, 'node-structure', `Nó ${node.id} mudou: origem (nome=${JSON.stringify(before.name)}, pai=${before.parentNodeId}, assignable=${before.assignable}) → reimportado (nome=${JSON.stringify(node.name)}, pai=${node.parentNodeId}, assignable=${node.assignable}).`);
    }
    const sourceMatrix = source.modelMatricesById.get(node.id);
    const outputMatrix = roundTrip.modelMatricesById.get(node.id);
    if (!sourceMatrix || !outputMatrix) {
      addFailure(checks, 'node-transform', `Transform do nó ${node.id} não pôde ser comparado.`);
    } else {
      for (let index = 0; index < 16; index += 1) {
        maxPositionDelta = Math.max(maxPositionDelta, Math.abs(sourceMatrix.elements[index]! - outputMatrix.elements[index]!));
      }
      if (sourceMatrix.elements.some((value, index) => !sameNumber(value, outputMatrix.elements[index]!))) {
        addFailure(checks, 'node-transform', `Transform global do nó ${node.id} mudou no round-trip.`);
      }
    }
    if (before.center && node.center && before.center.some((value, index) => !sameNumber(value, node.center![index]!))) {
      addFailure(checks, 'geometry-center', `Centro geométrico do nó ${node.id} mudou no round-trip.`);
    }
    if (before.bounds && node.bounds) {
      const boundsValues = [...before.bounds.min, ...before.bounds.max];
      const roundTripValues = [...node.bounds.min, ...node.bounds.max];
      if (boundsValues.some((value, index) => !sameNumber(value, roundTripValues[index]!))) {
        addFailure(checks, 'geometry-bounds', `Bounds do nó ${node.id} mudaram no round-trip.`);
      }
    } else if (Boolean(before.bounds) !== Boolean(node.bounds)) {
      addFailure(checks, 'geometry-bounds', `Disponibilidade de bounds do nó ${node.id} mudou no round-trip.`);
    }

    const sourceObject = source.objectsById.get(node.id);
    const outputObject = roundTrip.objectsById.get(node.id);
    if (sourceObject && outputObject
      && !numericRecordEqual(sourceComparableUserData(sourceObject), sourceComparableUserData(outputObject))) {
      addFailure(checks, 'node-extras-changed', `Extras do nó ${node.id} mudaram no round-trip.`);
    }
    if (sourceObject instanceof Mesh && outputObject instanceof Mesh) {
      const geometry = compareAttributes(sourceObject, outputObject);
      if (!geometry.equal) addFailure(checks, 'geometry-attributes', `A malha ${node.name} perdeu/alterou atributos, índices ou grupos de faces.`);
      if (!numericRecordEqual(sourceObject.geometry.userData, outputObject.geometry.userData)) {
        addFailure(checks, 'mesh-extras-changed', `Extras da geometria do nó ${node.id} mudaram no round-trip.`);
      }
    } else if ((sourceObject instanceof Mesh) !== (outputObject instanceof Mesh)) {
      addFailure(checks, 'geometry-type', `O tipo geométrico do nó ${node.name} mudou no round-trip.`);
    }
  }
  return maxPositionDelta;
}

/** Exports a new GLB, reimports it in memory, and blocks persistence if compared semantics were lost. */
export async function exportStudio3DGlbRoundTrip(input: {
  dataUrl: string;
  sourceAssetId: string;
  components: readonly Studio3DComponentDefinition[];
  mechanicalPreparation?: Studio3DMechanicalPreparation;
}): Promise<Studio3DGlbRoundTripResult> {
  const checks: Studio3DGlbRoundTripCheck[] = [];
  let sourceMeshCount = 0;
  let outputMeshCount = 0;
  let sourceMaterialSignatures = 0;
  let outputMaterialSignatures = 0;
  let maxPositionDelta: number | null = null;
  try {
    const sourceBytes = parseDataUrl(input.dataUrl, input.sourceAssetId);
    if (await sha256(sourceBytes) !== input.sourceAssetId.toLowerCase()) {
      throw new Error('Os bytes de origem não correspondem ao Asset ID/SHA-256 selecionado.');
    }
    const sourceGlb = parseGlbDocument(sourceBytes);
    validateGlbEmbeddedResources(sourceGlb.json);
    const sourceAsset = record(sourceGlb.json.asset);
    const sourceGltf = await new GLTFLoader().parseAsync(sourceBytes.buffer.slice(sourceBytes.byteOffset, sourceBytes.byteOffset + sourceBytes.byteLength), '');
    if (sourceGltf.scenes.length !== 1) throw new Error('Round-trip P2 suporta um único scene GLB; o original foi preservado.');
    if (sourceGltf.animations.length > 0) throw new Error('Round-trip com componentes foi bloqueado para GLB animado; os canais não serão achatados ou reescritos.');

    const embedded = restoreStudio3DGlbRoundTripScene(sourceGltf.scene);
    const components = input.components.length > 0 ? input.components.map(cloneComponent) : embedded?.components ?? [];
    const mechanicalPreparation = input.mechanicalPreparation ?? embedded?.mechanicalPreparation ?? undefined;
    if (components.length === 0) throw new Error('Crie e vincule componentes reais antes de exportar o round-trip P2.');
    const sourceScene = createGlbExportScene(sourceGltf.scene);
    const sourceInventory = inspectStudio3DGeometryNodes(sourceScene, input.sourceAssetId);
    if (!validateStudio3DComponentBindings(components, sourceInventory.bindings, input.sourceAssetId)) {
      throw new Error('Os componentes não correspondem aos nós reais e exclusivos desta versão GLB.');
    }
    if (sourceInventory.bindings.length > MAX_ROUNDTRIP_NODES) throw new Error(`O GLB excede o limite P2 de ${MAX_ROUNDTRIP_NODES} nós para metadados portáveis.`);
    for (const node of sourceInventory.bindings) {
      const object = sourceInventory.objectsById.get(node.id);
      if (!object) throw new Error(`O nó ${node.id} não pôde ser preparado para exportação.`);
      if (object.userData[SOURCE_NODE_ID_KEY] !== undefined) throw new Error('O GLB de origem já usa o namespace reservado de metadados Normandy.');
    }

    const sourceMeshes = [...sourceInventory.objectsById.values()].filter((object) => object instanceof Mesh);
    sourceMeshCount = sourceMeshes.length;
    const sourceTotalGeometryValues = sourceMeshes.reduce((sum, mesh) => sum + Object.keys(mesh.geometry.attributes)
      .reduce((attributeSum, name) => {
        const attribute = mesh.geometry.getAttribute(name);
        return attributeSum + attribute.count * attribute.itemSize;
      }, 0), 0);
    if (sourceTotalGeometryValues > MAX_GEOMETRY_VALUES) throw new Error('O GLB excede o limite P2 de 40 milhões de valores geométricos para comparação segura.');
    if (sourceMeshes.some((mesh) => mesh instanceof SkinnedMesh || mesh instanceof InstancedMesh)) {
      throw new Error('GLB com malhas skinned/instanciadas não é exportável como componentes independentes no P2.');
    }

    const sourceExtensionsUsed = gltfStringSet(sourceGlb.json, 'extensionsUsed');
    const sourceExtensionsRequired = gltfStringSet(sourceGlb.json, 'extensionsRequired');
    const metadata = makeSourceMetadata(input.sourceAssetId, components, mechanicalPreparation, sourceInventory);
    for (const [nodeId, object] of sourceInventory.objectsById) object.userData[SOURCE_NODE_ID_KEY] = nodeId;
    sourceScene.userData[STUDIO3D_GLTF_ROUNDTRIP_METADATA_KEY] = metadata;

    const hierarchy = buildStudio3DComponentHierarchy(sourceScene, sourceInventory, components, input.sourceAssetId);
    for (const component of components) {
      const groups = hierarchy.groupsById.get(component.id);
      if (groups) groups.transform.userData[EXPORT_WRAPPER_KEY] = { role: 'component', componentId: component.id, schemaVersion: 1 };
    }
    sourceScene.updateMatrixWorld(true);
    const exported = await new GLTFExporter().parseAsync(sourceScene, {
      binary: true, onlyVisible: false, truncateDrawRange: false, embedImages: true,
      includeCustomExtensions: true, animations: sourceGltf.animations,
    });
    if (!(exported instanceof ArrayBuffer)) throw new Error('O GLTFExporter não produziu um GLB binário.');
    let outputBytes = new Uint8Array(exported);
    if (outputBytes.byteLength > 32 * 1024 * 1024) throw new Error('O GLB exportado excede o limite pessoal de 32 MiB.');

    let outputGlb = parseGlbDocument(outputBytes);
    const outputAsset = record(outputGlb.json.asset);
    if (!outputAsset || !sourceAsset) throw new Error('O bloco asset do GLB não está disponível.');
    for (const key of ['copyright', 'minVersion', 'extras', 'extensions'] as const) {
      if (sourceAsset[key] !== undefined) outputAsset[key] = sourceAsset[key];
    }
    outputBytes = new Uint8Array(writeGlbDocument(outputGlb.json, outputGlb.chunks));
    const outputSha256 = await sha256(outputBytes);
    outputGlb = parseGlbDocument(outputBytes);
    const outputExtensionsUsed = gltfStringSet(outputGlb.json, 'extensionsUsed');
    const outputExtensionsRequired = gltfStringSet(outputGlb.json, 'extensionsRequired');
    const missingRequired = sourceExtensionsRequired.filter((extension) => !outputExtensionsRequired.includes(extension));
    const missingUsed = sourceExtensionsUsed.filter((extension) => !outputExtensionsUsed.includes(extension));
    if (missingRequired.length > 0) {
      addFailure(checks, 'required-extensions-lost', `O GLB deixou de declarar extensões obrigatórias: ${missingRequired.join(', ')}.`);
    }
    if (missingUsed.length > 0) {
      addCheck(checks, 'optional-extensions-lost', 'warning', `Extensões de origem não reapareceram no output: ${missingUsed.join(', ')}; confirme os recursos que dependem delas.`);
    }
    if (sourceAsset.extras !== undefined && !numericRecordEqual(sourceAsset.extras, outputAsset.extras)) addFailure(checks, 'asset-extras-lost', 'Extras do bloco asset não sobreviveram ao GLB exportado.');
    if (sourceAsset.extensions !== undefined && !numericRecordEqual(sourceAsset.extensions, outputAsset.extensions)) {
      addCheck(checks, 'asset-extensions-changed', 'warning', 'Extensões do bloco asset não foram preservadas exatamente.');
    }
    const sourceRootExtensions = sourceGlb.json.extensions;
    if (sourceRootExtensions !== undefined && !numericRecordEqual(sourceRootExtensions, outputGlb.json.extensions)) {
      addCheck(checks, 'root-extensions-changed', 'warning', 'Extensões globais do GLB não foram preservadas exatamente; revisão externa necessária.');
    }

    const outputGltf = await new GLTFLoader().parseAsync(outputBytes.buffer.slice(outputBytes.byteOffset, outputBytes.byteOffset + outputBytes.byteLength), '');
    const restoredMetadata = restoreStudio3DGlbRoundTripScene(outputGltf.scene);
    if (!restoredMetadata) throw new Error('Os metadados versionados de componentes não foram reimportados do GLB.');
    if (JSON.stringify(restoredMetadata.components) !== JSON.stringify(components)
      || JSON.stringify(restoredMetadata.mechanicalPreparation ?? null) !== JSON.stringify(mechanicalPreparation ?? null)) {
      addFailure(checks, 'component-metadata-changed', 'Identidade, transforms, pivôs, eixos ou associações P1 mudaram nos metadados do GLB.');
    }
    const outputInventory = inspectStudio3DGeometryNodes(outputGltf.scene, outputSha256);
    if (!validateStudio3DComponentBindings(restoredMetadata.components, outputInventory.bindings, outputSha256)) {
      addFailure(checks, 'reimport-bindings-invalid', 'Os componentes do round-trip não correspondem aos nós reimportados.');
    }
    maxPositionDelta = compareNodeInventories(sourceInventory, outputInventory, checks);
    for (const sourceNode of sourceInventory.bindings) {
      const sourceObject = sourceInventory.objectsById.get(sourceNode.id);
      const outputObject = outputInventory.objectsById.get(sourceNode.id);
      if (sourceObject && outputObject
        && !numericRecordEqual(sourceComparableUserData(sourceObject), sourceComparableUserData(outputObject))) {
        addFailure(checks, 'node-extras-changed', `Extras do nó ${sourceNode.id} mudaram no round-trip.`);
      }
      if (sourceObject instanceof Mesh && outputObject instanceof Mesh
        && !numericRecordEqual(sourceObject.geometry.userData, outputObject.geometry.userData)) {
        addFailure(checks, 'mesh-extras-changed', `Extras da malha ${sourceNode.id} mudaram no round-trip.`);
      }
    }
    const sourceMaterials = collectMaterialSignatures(sourceInventory);
    const outputMaterials = collectMaterialSignatures(outputInventory);
    sourceMaterialSignatures = sourceMaterials.size;
    outputMaterialSignatures = outputMaterials.size;
    for (const [nodeId, sourceSignature] of sourceMaterials) {
      const outputSignature = outputMaterials.get(nodeId);
      if (!outputSignature || !numericRecordEqual(sourceSignature, outputSignature)) {
        addFailure(checks, 'material-preservation', `Materiais, PBR ou vínculo de material no nó ${nodeId} mudaram no round-trip.`);
      }
    }
    if (sourceMaterials.size !== outputMaterials.size) addFailure(checks, 'material-count', 'A contagem de meshes com materiais mudou no round-trip.');
    await compareTexturePixels(sourceInventory, outputInventory, checks);
    if (!checks.some((check) => check.severity === 'error' || check.severity === 'warning')) {
      addCheck(checks, 'roundtrip-verified', 'info', 'Hierarquia, geometria, transforms, metadados de componente, P1 e materiais passaram na comparação estrutural do round-trip.');
    }
    outputMeshCount = [...outputInventory.objectsById.values()].filter((object) => object instanceof Mesh).length;
    return roundTripResult(checks, {
      outputBytes: outputBytes.buffer,
      outputAssetId: outputSha256,
      components: restoredMetadata.components,
      sceneNodes: outputInventory.bindings,
      mechanicalPreparation: restoredMetadata.mechanicalPreparation,
      sourceMeshCount,
      outputMeshCount,
      sourceMaterialSignatures,
      outputMaterialSignatures,
      maxPositionDelta,
    });
  } catch (reason) {
    addFailure(checks, 'roundtrip-blocked', reason instanceof Error ? reason.message : String(reason));
    return roundTripResult(checks, { sourceMeshCount, outputMeshCount, sourceMaterialSignatures, outputMaterialSignatures, maxPositionDelta });
  }
}
