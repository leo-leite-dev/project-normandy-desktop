import { ArrowDown, ArrowUp, Box, MousePointer2, Paintbrush, RotateCcw, Scan, Square, Undo2 } from 'lucide-react';
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import {
  AmbientLight, Box3, BufferAttribute, BufferGeometry, Color, DirectionalLight, DoubleSide,
  DynamicDrawUsage, GridHelper, Group, Mesh, MeshBasicMaterial, MeshStandardMaterial,
  PerspectiveCamera, Raycaster, Scene, Skeleton, Sphere, Texture, Vector2, Vector3, WebGLRenderer,
} from 'three';
import type { AnimationClip, Material, Object3D, SkinnedMesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import type { Studio3DMaterial } from '../services/studio3d-materials';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding } from '../types';
import {
  buildStudio3DComponentHierarchy, captureStudio3DGeometryNodeStates, inspectStudio3DGeometryNodes,
  restoreStudio3DGeometryNodes, updateStudio3DComponentHierarchy,
  type Studio3DComponentHierarchy, type Studio3DGeometryNodeInventory,
  type Studio3DOriginalNodeState,
} from '../services/studio3d-components';
import { restoreStudio3DGlbRoundTripScene, type RestoredStudio3DGlbMetadata } from '../services/studio3d-glb-roundtrip';
import { visiblePaintFaceIds, type Studio3DPaintFaceVisibility, type Studio3DPaintPlanFaceBinding } from '../services/studio3d-paint-plan-binding';
import { proposeConnectedEngineFaces, type Studio3DTopologyFaceEvidence, type Studio3DTopologyProposal } from '../services/studio3d-face-topology';
import {
  buildStudio3DFaceSpatialIndex, changeStudio3DFaceSelection, clearStudio3DFaceSelection,
  studio3dFacesWithinBrush, undoStudio3DFaceSelection,
  type Studio3DFaceSelectionAction, type Studio3DFaceSelectionDelta, type Studio3DFaceSpatialIndex,
} from '../services/studio3d-face-selection';

export interface Model3DInspection {
  meshCount: number;
  vertices: number;
  triangles: number;
  materialCount: number;
  meshesWithUv: number;
  meshesWithoutUv: number;
  meshesWithNormals: number;
  meshesWithVertexColors: number;
  textureCount: number;
  connectedParts: number | null;
  boundaryEdges: number | null;
  nonManifoldEdges: number | null;
  degenerateTriangles: number | null;
  topologyAnalysis: 'complete' | 'limit-exceeded';
  skinnedMeshes: number;
  bones: number;
  animations: number;
  bounds: [number, number, number];
}

export interface Model3DAssetInput {
  filename: string;
  mime: string;
  dataUrl: string;
  assetId?: string;
}

export interface Model3DRegionSelectionState {
  selectionMode: 'navigate' | 'select';
  selectedFaceCount: number;
  assignedFaceCount: number;
  canUndoRegionMaterial: boolean;
}

export interface Model3DViewerHandle {
  applyMaterialToSelectedFaces: (material: Studio3DMaterial) => number;
  undoRegionMaterial: () => boolean;
  restoreRegionMaterials: () => number;
}

const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const MAX_TOPOLOGY_TRIANGLES = 250_000;
const MAX_FACE_SELECTION_UNDO = 40;
const MAX_FACE_SELECTION_UNDO_FACES = 500_000;
const DEFAULT_FACE_BRUSH_RADIUS = 0.16;
const EMPTY_COMPONENT_DEFINITIONS: readonly Studio3DComponentDefinition[] = [];

interface FaceSelectionStroke {
  changes: Map<Mesh, Studio3DFaceSelectionDelta>;
  action: Studio3DFaceSelectionAction;
  lastX: number;
  lastY: number;
  lastPaintAt: number;
}

interface FaceSelectionHistoryEntry {
  changes: Map<Mesh, Studio3DFaceSelectionDelta>;
}

interface RegionMaterialChange {
  mesh: Mesh;
  faceIndices: number[];
  before: Studio3DMaterial | null;
  after: Studio3DMaterial | null;
}

interface RegionMaterialHistoryEntry {
  changes: RegionMaterialChange[];
}

interface MeshFaceHighlight {
  geometry: BufferGeometry;
  mesh: Mesh;
  material: Material;
  indexAttribute: BufferAttribute;
  faceIndices: number[];
  faceToSlot: Map<number, number>;
  capacity: number;
}

export function model3DCameraFitDistance(radius: number, verticalFovDegrees: number, aspectRatio: number, margin = 1.12): number {
  const safeRadius = Number.isFinite(radius) && radius > 0 ? radius : 0.25;
  const safeFovDegrees = Number.isFinite(verticalFovDegrees) ? Math.min(Math.max(verticalFovDegrees, 1), 179) : 42;
  const safeAspect = Number.isFinite(aspectRatio) ? Math.max(aspectRatio, 0.01) : 1;
  const verticalFov = safeFovDegrees * Math.PI / 180;
  const horizontalFov = 2 * Math.atan(Math.tan(verticalFov / 2) * safeAspect);
  const limitingFov = Math.min(verticalFov, horizontalFov);
  return safeRadius / Math.sin(limitingFov / 2) * Math.max(margin, 1);
}

interface MeshTopology {
  connectedParts: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  degenerateTriangles: number;
}

function selectedFaceVertexIndex(mesh: Mesh, faceIndex: number, corner: number): number {
  const offset = faceIndex * 3 + corner;
  return mesh.geometry.index?.getX(offset) ?? offset;
}

function createFaceHighlight(mesh: Mesh, material?: Material): MeshFaceHighlight | null {
  const position = mesh.geometry.getAttribute('position');
  if (!position) return null;
  const faceCount = Math.floor((mesh.geometry.index?.count ?? position.count) / 3);
  if (!faceCount) return null;
  const IndexArray = position.count > 65_535 ? Uint32Array : Uint16Array;
  const indexArray = new IndexArray(faceCount * 3);
  const geometry = new BufferGeometry();
  const positionAttribute = position instanceof BufferAttribute
    ? new BufferAttribute(position.array, position.itemSize, position.normalized)
    : (() => {
      const positions = new Float32Array(position.count * 3);
      for (let index = 0; index < position.count; index += 1) {
        positions[index * 3] = position.getX(index);
        positions[index * 3 + 1] = position.getY(index);
        positions[index * 3 + 2] = position.getZ(index);
      }
      return new BufferAttribute(positions, 3);
    })();
  geometry.setAttribute('position', positionAttribute);
  const indexAttribute = new BufferAttribute(indexArray, 1).setUsage(DynamicDrawUsage);
  geometry.setIndex(indexAttribute);
  geometry.setDrawRange(0, 0);
  const overlayMaterial = material ?? new MeshBasicMaterial({
    color: 0x36dfff,
    side: DoubleSide,
    transparent: true,
    opacity: 0.48,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  const overlay = new Mesh(geometry, overlayMaterial);
  overlay.name = material ? 'NormandyRegionMaterialOverlay' : 'NormandyFaceSelectionOverlay';
  overlay.userData['studio3dFaceSelectionOverlay'] = true;
  overlay.renderOrder = material ? 10 : 11;
  overlay.frustumCulled = false;
  overlay.matrixAutoUpdate = false;
  overlay.matrix.identity();
  mesh.add(overlay);
  return { geometry, mesh: overlay, material: overlayMaterial, indexAttribute, faceIndices: [], faceToSlot: new Map(), capacity: faceCount };
}

function regionMaterialKey(material: Studio3DMaterial): string {
  return [material.id, material.baseColor, material.metallic, material.roughness, material.emissive].join('|');
}

function createRegionMaterialPreview(material: Studio3DMaterial): MeshStandardMaterial {
  return new MeshStandardMaterial({
    color: new Color(material.baseColor),
    metalness: material.metallic,
    roughness: material.roughness,
    emissive: new Color(material.emissive),
    emissiveIntensity: material.emissive.toLowerCase() === '#000000' ? 0 : 1,
    side: DoubleSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
}

function updateFaceHighlight(mesh: Mesh, state: MeshFaceHighlight, delta: Studio3DFaceSelectionDelta): boolean {
  let firstDirtySlot = Number.POSITIVE_INFINITY;
  let lastDirtySlot = -1;
  const indexArray = state.indexAttribute.array as Uint16Array | Uint32Array;
  for (const faceIndex of delta.added) {
    if (state.faceToSlot.has(faceIndex) || state.faceIndices.length >= state.capacity) continue;
    const slot = state.faceIndices.length;
    state.faceIndices.push(faceIndex);
    state.faceToSlot.set(faceIndex, slot);
    const offset = slot * 3;
    indexArray[offset] = selectedFaceVertexIndex(mesh, faceIndex, 0);
    indexArray[offset + 1] = selectedFaceVertexIndex(mesh, faceIndex, 1);
    indexArray[offset + 2] = selectedFaceVertexIndex(mesh, faceIndex, 2);
    firstDirtySlot = Math.min(firstDirtySlot, slot);
    lastDirtySlot = Math.max(lastDirtySlot, slot);
  }
  for (const faceIndex of delta.removed) {
    const slot = state.faceToSlot.get(faceIndex);
    if (slot === undefined) continue;
    const lastSlot = state.faceIndices.length - 1;
    if (slot !== lastSlot) {
      const movedFace = state.faceIndices[lastSlot];
      if (movedFace === undefined) continue;
      const destination = slot * 3;
      const source = lastSlot * 3;
      indexArray[destination] = indexArray[source] ?? 0;
      indexArray[destination + 1] = indexArray[source + 1] ?? 0;
      indexArray[destination + 2] = indexArray[source + 2] ?? 0;
      state.faceIndices[slot] = movedFace;
      state.faceToSlot.set(movedFace, slot);
      firstDirtySlot = Math.min(firstDirtySlot, slot);
      lastDirtySlot = Math.max(lastDirtySlot, slot);
    }
    state.faceIndices.pop();
    state.faceToSlot.delete(faceIndex);
    firstDirtySlot = Math.min(firstDirtySlot, lastSlot);
    lastDirtySlot = Math.max(lastDirtySlot, lastSlot);
  }
  if (lastDirtySlot >= firstDirtySlot) {
    state.indexAttribute.clearUpdateRanges();
    state.indexAttribute.addUpdateRange(firstDirtySlot * 3, (lastDirtySlot - firstDirtySlot + 1) * 3);
    state.indexAttribute.needsUpdate = true;
  }
  state.geometry.setDrawRange(0, state.faceIndices.length * 3);
  return state.faceIndices.length === 0;
}

function disposeFaceHighlights(highlights: Map<Mesh, MeshFaceHighlight>): void {
  for (const highlight of highlights.values()) {
    highlight.mesh.removeFromParent();
    highlight.geometry.dispose();
    highlight.material.dispose();
  }
  highlights.clear();
}

function disposeRegionMaterialHighlights(highlights: Map<Mesh, Map<string, MeshFaceHighlight>>): void {
  for (const meshHighlights of highlights.values()) {
    for (const highlight of meshHighlights.values()) {
      highlight.mesh.removeFromParent();
      highlight.geometry.dispose();
      highlight.material.dispose();
    }
    meshHighlights.clear();
  }
  highlights.clear();
}

function sameStudio3DMaterial(left: Studio3DMaterial, right: Studio3DMaterial): boolean {
  return left.id === right.id && left.baseColor === right.baseColor && left.metallic === right.metallic
    && left.roughness === right.roughness && left.emissive === right.emissive;
}

function inspectMeshTopology(meshes: readonly Mesh[], triangleCount: number): MeshTopology | null {
  if (triangleCount > MAX_TOPOLOGY_TRIANGLES) return null;
  let connectedParts = 0;
  let boundaryEdges = 0;
  let nonManifoldEdges = 0;
  let degenerateTriangles = 0;

  for (const mesh of meshes) {
    const position = mesh.geometry.getAttribute('position');
    if (!position) continue;
    const vertexCount = position.count;
    const index = mesh.geometry.index;
    const indexCount = index?.count ?? vertexCount;
    const parents = new Int32Array(vertexCount);
    const ranks = new Uint8Array(vertexCount);
    const used = new Uint8Array(vertexCount);
    const edges = new Map<number, number>();
    let meshParts = 0;
    for (let vertex = 0; vertex < vertexCount; vertex += 1) parents[vertex] = vertex;

    const findRoot = (vertex: number): number => {
      let root = vertex;
      while ((parents[root] ?? root) !== root) root = parents[root] ?? root;
      while (parents[vertex] !== vertex) {
        const parent = parents[vertex] ?? vertex;
        parents[vertex] = root;
        vertex = parent;
      }
      return root;
    };
    const join = (left: number, right: number) => {
      if (!used[left]) { used[left] = 1; meshParts += 1; }
      if (!used[right]) { used[right] = 1; meshParts += 1; }
      let leftRoot = findRoot(left);
      let rightRoot = findRoot(right);
      if (leftRoot === rightRoot) return;
      if ((ranks[leftRoot] ?? 0) < (ranks[rightRoot] ?? 0)) [leftRoot, rightRoot] = [rightRoot, leftRoot];
      parents[rightRoot] = leftRoot;
      if ((ranks[leftRoot] ?? 0) === (ranks[rightRoot] ?? 0)) ranks[leftRoot] = (ranks[leftRoot] ?? 0) + 1;
      meshParts -= 1;
    };
    const addEdge = (left: number, right: number) => {
      const min = Math.min(left, right);
      const max = Math.max(left, right);
      const key = min * vertexCount + max;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    };

    for (let offset = 0; offset + 2 < indexCount; offset += 3) {
      const a = index ? index.getX(offset) : offset;
      const b = index ? index.getX(offset + 1) : offset + 1;
      const c = index ? index.getX(offset + 2) : offset + 2;
      if (a < 0 || b < 0 || c < 0 || a >= vertexCount || b >= vertexCount || c >= vertexCount) continue;
      if (a === b || b === c || c === a) {
        degenerateTriangles += 1;
        continue;
      }
      join(a, b);
      join(b, c);
      join(c, a);
      addEdge(a, b);
      addEdge(b, c);
      addEdge(c, a);
    }
    connectedParts += meshParts;
    for (const count of edges.values()) {
      if (count === 1) boundaryEdges += 1;
      else if (count > 2) nonManifoldEdges += 1;
    }
  }
  return { connectedParts, boundaryEdges, nonManifoldEdges, degenerateTriangles };
}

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

export function inspectModel3DScene(root: Object3D, animations: readonly AnimationClip[] = []): Model3DInspection {
  let meshCount = 0;
  let vertices = 0;
  let triangles = 0;
  let meshesWithUv = 0;
  let meshesWithoutUv = 0;
  let skinnedMeshes = 0;
  let bones = 0;
  let meshesWithNormals = 0;
  let meshesWithVertexColors = 0;
  const materials = new Set<Material>();
  const textures = new Set<Texture>();
  const skeletons = new Set<Skeleton>();
  const meshes: Mesh[] = [];
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    meshes.push(node);
    meshCount += 1;
    const position = node.geometry.getAttribute('position');
    if (position) {
      vertices += position.count;
      triangles += Math.floor((node.geometry.index?.count ?? position.count) / 3);
    }
    if (node.geometry.getAttribute('uv')) meshesWithUv += 1;
    else meshesWithoutUv += 1;
    if (node.geometry.getAttribute('normal')) meshesWithNormals += 1;
    if (node.geometry.getAttribute('color')) meshesWithVertexColors += 1;
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      materials.add(material);
      for (const value of Object.values(material)) {
        if (value instanceof Texture) textures.add(value);
      }
    }
    if ('isSkinnedMesh' in node && (node as SkinnedMesh).isSkinnedMesh) {
      skinnedMeshes += 1;
      const skeleton = (node as SkinnedMesh).skeleton;
      if (!skeletons.has(skeleton)) {
        skeletons.add(skeleton);
        bones += skeleton.bones.length;
      }
    }
  });
  const bounds = new Box3().setFromObject(root);
  const size = bounds.isEmpty() ? new Vector3() : bounds.getSize(new Vector3());
  const topology = inspectMeshTopology(meshes, triangles);
  return {
    meshCount, vertices, triangles, materialCount: materials.size, meshesWithUv, meshesWithoutUv,
    meshesWithNormals, meshesWithVertexColors, textureCount: textures.size,
    connectedParts: topology?.connectedParts ?? null,
    boundaryEdges: topology?.boundaryEdges ?? null,
    nonManifoldEdges: topology?.nonManifoldEdges ?? null,
    degenerateTriangles: topology?.degenerateTriangles ?? null,
    topologyAnalysis: topology ? 'complete' : 'limit-exceeded',
    skinnedMeshes, bones, animations: animations.length,
    bounds: [size.x, size.y, size.z].map((axis) => Number(axis.toFixed(4))) as [number, number, number],
  };
}

function disposeObject(root: Object3D): void {
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      for (const value of Object.values(material)) {
        if (value instanceof Texture) value.dispose();
      }
      material.dispose();
    }
  });
}

export const Model3DViewer = forwardRef<Model3DViewerHandle, {
  model: Model3DAssetInput;
  componentDefinitions?: readonly Studio3DComponentDefinition[];
  onSceneNodes?: (nodes: Studio3DGeometryNodeBinding[]) => void;
  onComponentBindingError?: (message: string | null) => void;
  onEmbeddedRoundTripMetadata?: (metadata: RestoredStudio3DGlbMetadata | null) => void;
  materialPreview?: Studio3DMaterial | null;
  faceEvidenceOverlay?: Studio3DPaintPlanFaceBinding | null;
  faceEvidenceVisibility?: Studio3DPaintFaceVisibility;
  faceTopologyEvidence?: Studio3DTopologyFaceEvidence | null;
  faceTopologyProposalVisible?: boolean;
  faceTopologyUncertainVisible?: boolean;
  faceSelectionEnabled?: boolean;
  onFaceSelectionState?: (state: Model3DRegionSelectionState) => void;
  onFaceEvidenceError?: (message: string | null) => void;
  onFaceTopologyProposal?: (proposal: Studio3DTopologyProposal | null) => void;
  onFaceTopologyError?: (message: string | null) => void;
  onInspection: (inspection: Model3DInspection) => void;
  onError: (message: string | null) => void;
}>(function Model3DViewer({ model, componentDefinitions = EMPTY_COMPONENT_DEFINITIONS, onSceneNodes, onComponentBindingError, onEmbeddedRoundTripMetadata, materialPreview = null, faceEvidenceOverlay = null, faceEvidenceVisibility, faceTopologyEvidence = null, faceTopologyProposalVisible = false, faceTopologyUncertainVisible = true, faceSelectionEnabled = false, onFaceSelectionState, onFaceEvidenceError, onFaceTopologyProposal, onFaceTopologyError, onInspection, onError }, ref) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const cameraRef = useRef<PerspectiveCamera | null>(null);
  const rendererRef = useRef<WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelRootRef = useRef<Object3D | null>(null);
  const sourceSceneRef = useRef<Object3D | null>(null);
  const nodeInventoryRef = useRef<Studio3DGeometryNodeInventory | null>(null);
  const originalNodeStatesRef = useRef<Map<string, Studio3DOriginalNodeState>>(new Map());
  const componentHierarchyRef = useRef<Studio3DComponentHierarchy | null>(null);
  const componentStructureSignatureRef = useRef<string | null>(null);
  const onSceneNodesRef = useRef(onSceneNodes);
  const onComponentBindingErrorRef = useRef(onComponentBindingError);
  const onEmbeddedRoundTripMetadataRef = useRef(onEmbeddedRoundTripMetadata);
  onEmbeddedRoundTripMetadataRef.current = onEmbeddedRoundTripMetadata;

  const clearComponentHierarchy = () => {
    const inventory = nodeInventoryRef.current;
    if (inventory) restoreStudio3DGeometryNodes(inventory, originalNodeStatesRef.current);
    for (const root of componentHierarchyRef.current?.roots ?? []) root.removeFromParent();
    componentHierarchyRef.current = null;
    componentStructureSignatureRef.current = null;
  };
  const originalMaterialsRef = useRef(new Map<Mesh, Material | Material[]>());
  const previewMaterialRef = useRef<Material | null>(null);
  const selectableMeshesRef = useRef<Mesh[]>([]);
  const spatialIndicesRef = useRef(new Map<Mesh, Studio3DFaceSpatialIndex>());
  const selectedFacesRef = useRef(new Map<Mesh, Set<number>>());
  const faceHighlightsRef = useRef(new Map<Mesh, MeshFaceHighlight>());
  const regionAssignmentsRef = useRef(new Map<Mesh, Map<number, Studio3DMaterial>>());
  const regionMaterialHighlightsRef = useRef(new Map<Mesh, Map<string, MeshFaceHighlight>>());
  const paintEvidenceHighlightsRef = useRef(new Map<Mesh, Map<string, MeshFaceHighlight>>());
  const topologyProposalHighlightsRef = useRef(new Map<Mesh, Map<string, MeshFaceHighlight>>());
  const [topologyProposal, setTopologyProposal] = useState<Studio3DTopologyProposal | null>(null);
  const regionMaterialHistoryRef = useRef<RegionMaterialHistoryEntry[]>([]);
  const regionMaterialHistoryFaceCountRef = useRef(0);
  const assignedRegionFaceCountRef = useRef(0);
  const selectionHistoryRef = useRef<FaceSelectionHistoryEntry[]>([]);
  const selectionHistoryFaceCountRef = useRef(0);
  const selectedFaceCountRef = useRef(0);
  const raycasterRef = useRef(new Raycaster());
  const pointerRef = useRef(new Vector2());
  const [wireframe, setWireframe] = useState(false);
  const [modelLoaded, setModelLoaded] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);
  const [faceSelectionMode, setFaceSelectionMode] = useState<'navigate' | 'select'>('navigate');
  const [faceSelectionAction, setFaceSelectionAction] = useState<Studio3DFaceSelectionAction>('add');
  const [faceBrushRadius, setFaceBrushRadius] = useState(DEFAULT_FACE_BRUSH_RADIUS);
  const [selectedFaceCount, setSelectedFaceCount] = useState(0);
  const [assignedRegionFaceCount, setAssignedRegionFaceCount] = useState(0);
  const [canUndoFaceSelection, setCanUndoFaceSelection] = useState(false);
  const [canUndoRegionMaterial, setCanUndoRegionMaterial] = useState(false);
  const [faceIndexStatus, setFaceIndexStatus] = useState<'idle' | 'building' | 'ready' | 'unavailable'>('idle');
  const [componentTransformRevision, setComponentTransformRevision] = useState(0);

  onSceneNodesRef.current = onSceneNodes;
  onComponentBindingErrorRef.current = onComponentBindingError;

  const fitModel = useCallback(() => {
    const root = modelRootRef.current;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!root || !camera || !controls) return;
    const bounds = new Box3().setFromObject(root);
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(sphere.radius, 0.25);
    const distance = model3DCameraFitDistance(radius, camera.fov, camera.aspect);
    camera.near = Math.max(radius / 1000, 0.001);
    camera.far = radius * 100;
    camera.position.copy(sphere.center).addScaledVector(new Vector3(2.8, 1.8, 2.8).normalize(), distance);
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    controls.minDistance = radius * 0.15;
    controls.maxDistance = radius * 15;
    controls.update();
  }, []);

  function updateMeshFaceHighlight(mesh: Mesh, delta: Studio3DFaceSelectionDelta): void {
    if (delta.added.length === 0 && delta.removed.length === 0) return;
    let highlight = faceHighlightsRef.current.get(mesh);
    if (!highlight && delta.added.length > 0) {
      highlight = createFaceHighlight(mesh) ?? undefined;
      if (highlight) faceHighlightsRef.current.set(mesh, highlight);
    }
    if (!highlight) return;
    if (updateFaceHighlight(mesh, highlight, delta)) {
      highlight.mesh.removeFromParent();
      highlight.geometry.dispose();
      highlight.material.dispose();
      faceHighlightsRef.current.delete(mesh);
    }
  }

  function appendStrokeDelta(stroke: FaceSelectionStroke, mesh: Mesh, delta: Studio3DFaceSelectionDelta): void {
    if (delta.added.length === 0 && delta.removed.length === 0) return;
    const existing = stroke.changes.get(mesh) ?? { added: [], removed: [] };
    existing.added.push(...delta.added);
    existing.removed.push(...delta.removed);
    stroke.changes.set(mesh, existing);
  }

  function rememberSelectionHistory(changes: Map<Mesh, Studio3DFaceSelectionDelta>): void {
    if (![...changes.values()].some((change) => change.added.length > 0 || change.removed.length > 0)) return;
    const history = selectionHistoryRef.current;
    const changedFaces = [...changes.values()].reduce((count, change) => count + change.added.length + change.removed.length, 0);
    history.push({ changes });
    selectionHistoryFaceCountRef.current += changedFaces;
    while (history.length > MAX_FACE_SELECTION_UNDO || selectionHistoryFaceCountRef.current > MAX_FACE_SELECTION_UNDO_FACES) {
      const oldest = history.shift();
      if (!oldest) break;
      selectionHistoryFaceCountRef.current -= [...oldest.changes.values()]
        .reduce((count, change) => count + change.added.length + change.removed.length, 0);
    }
    setCanUndoFaceSelection(history.length > 0);
  }

  function updateSelectedFaceCount(delta: Studio3DFaceSelectionDelta): void {
    selectedFaceCountRef.current = Math.max(
      0,
      selectedFaceCountRef.current + delta.added.length - delta.removed.length,
    );
    setSelectedFaceCount(selectedFaceCountRef.current);
  }

  function applyFaceSelection(mesh: Mesh, faces: readonly number[], action: Studio3DFaceSelectionAction, stroke?: FaceSelectionStroke): void {
    const selected = selectedFacesRef.current.get(mesh) ?? new Set<number>();
    const delta = changeStudio3DFaceSelection(selected, faces, action);
    if (delta.added.length === 0 && delta.removed.length === 0) return;
    if (selected.size > 0) selectedFacesRef.current.set(mesh, selected);
    else selectedFacesRef.current.delete(mesh);
    updateMeshFaceHighlight(mesh, delta);
    updateSelectedFaceCount(delta);
    if (stroke) appendStrokeDelta(stroke, mesh, delta);
  }

  function finishFaceSelectionStroke(stroke: FaceSelectionStroke | null): void {
    if (!stroke) return;
    rememberSelectionHistory(stroke.changes);
  }

  function undoFaceSelection(): void {
    const entry = selectionHistoryRef.current.pop();
    if (!entry) return;
    selectionHistoryFaceCountRef.current -= [...entry.changes.values()]
      .reduce((count, change) => count + change.added.length + change.removed.length, 0);
    let countDelta = 0;
    for (const [mesh, change] of entry.changes) {
      const selected = selectedFacesRef.current.get(mesh) ?? new Set<number>();
      undoStudio3DFaceSelection(selected, change);
      const inverse = { added: change.removed, removed: change.added };
      updateMeshFaceHighlight(mesh, inverse);
      if (selected.size > 0) selectedFacesRef.current.set(mesh, selected);
      else selectedFacesRef.current.delete(mesh);
      countDelta += change.removed.length - change.added.length;
    }
    selectedFaceCountRef.current = Math.max(0, selectedFaceCountRef.current + countDelta);
    setSelectedFaceCount(selectedFaceCountRef.current);
    setCanUndoFaceSelection(selectionHistoryRef.current.length > 0);
  }

  function clearFaceSelection(): void {
    if (selectedFaceCountRef.current === 0) return;
    const changes = new Map<Mesh, Studio3DFaceSelectionDelta>();
    for (const [mesh, selected] of selectedFacesRef.current) {
      const delta = clearStudio3DFaceSelection(selected);
      updateMeshFaceHighlight(mesh, delta);
      changes.set(mesh, delta);
    }
    selectedFacesRef.current.clear();
    selectedFaceCountRef.current = 0;
    setSelectedFaceCount(0);
    rememberSelectionHistory(changes);
  }

  function rememberRegionMaterialHistory(changes: RegionMaterialChange[]): void {
    if (changes.length === 0) return;
    const changedFaces = changes.reduce((count, change) => count + change.faceIndices.length, 0);
    const history = regionMaterialHistoryRef.current;
    history.push({ changes });
    regionMaterialHistoryFaceCountRef.current += changedFaces;
    while (history.length > MAX_FACE_SELECTION_UNDO || regionMaterialHistoryFaceCountRef.current > MAX_FACE_SELECTION_UNDO_FACES) {
      const oldest = history.shift();
      if (!oldest) break;
      regionMaterialHistoryFaceCountRef.current -= oldest.changes.reduce((count, change) => count + change.faceIndices.length, 0);
    }
    setCanUndoRegionMaterial(history.length > 0);
  }

  function applyRegionMaterialChanges(changes: readonly RegionMaterialChange[], reverse = false): number {
    const overlayBatches = new Map<Mesh, Map<string, { material: Studio3DMaterial; added: number[]; removed: number[] }>>();
    let assignedDelta = 0;
    let changedFaces = 0;
    const addOverlayDelta = (mesh: Mesh, material: Studio3DMaterial, faceIndex: number, action: 'added' | 'removed') => {
      let byMaterial = overlayBatches.get(mesh);
      if (!byMaterial) { byMaterial = new Map(); overlayBatches.set(mesh, byMaterial); }
      const key = regionMaterialKey(material);
      let batch = byMaterial.get(key);
      if (!batch) { batch = { material, added: [], removed: [] }; byMaterial.set(key, batch); }
      batch[action].push(faceIndex);
    };

    for (const change of changes) {
      const from = reverse ? change.after : change.before;
      const to = reverse ? change.before : change.after;
      const assignments = regionAssignmentsRef.current.get(change.mesh) ?? new Map<number, Studio3DMaterial>();
      for (const faceIndex of change.faceIndices) {
        const current = assignments.get(faceIndex) ?? null;
        if ((from === null && current !== null) || (from !== null && (!current || !sameStudio3DMaterial(current, from)))) continue;
        if (from && to && sameStudio3DMaterial(from, to)) continue;
        if (from) addOverlayDelta(change.mesh, from, faceIndex, 'removed');
        if (to) addOverlayDelta(change.mesh, to, faceIndex, 'added');
        if (to) assignments.set(faceIndex, to);
        else assignments.delete(faceIndex);
        assignedDelta += Number(to !== null) - Number(from !== null);
        changedFaces += 1;
      }
      if (assignments.size > 0) regionAssignmentsRef.current.set(change.mesh, assignments);
      else regionAssignmentsRef.current.delete(change.mesh);
    }

    for (const [mesh, byMaterial] of overlayBatches) {
      let overlays = regionMaterialHighlightsRef.current.get(mesh);
      if (!overlays) { overlays = new Map(); regionMaterialHighlightsRef.current.set(mesh, overlays); }
      for (const [key, batch] of byMaterial) {
        let highlight = overlays.get(key);
        if (!highlight && batch.added.length > 0) {
          highlight = createFaceHighlight(mesh, createRegionMaterialPreview(batch.material)) ?? undefined;
          if (highlight) overlays.set(key, highlight);
        }
        if (!highlight) continue;
        if (updateFaceHighlight(mesh, highlight, batch)) {
          highlight.mesh.removeFromParent();
          highlight.geometry.dispose();
          highlight.material.dispose();
          overlays.delete(key);
        }
      }
      if (overlays.size === 0) regionMaterialHighlightsRef.current.delete(mesh);
    }

    assignedRegionFaceCountRef.current = Math.max(0, assignedRegionFaceCountRef.current + assignedDelta);
    setAssignedRegionFaceCount(assignedRegionFaceCountRef.current);
    return changedFaces;
  }

  function applyMaterialToSelectedFaces(material: Studio3DMaterial): number {
    if (selectedFaceCountRef.current === 0) return 0;
    const snapshot = { ...material };
    const changes: RegionMaterialChange[] = [];
    for (const [mesh, selectedFaces] of selectedFacesRef.current) {
      const assignments = regionAssignmentsRef.current.get(mesh);
      const byPreviousMaterial = new Map<string, { material: Studio3DMaterial | null; faces: number[] }>();
      for (const faceIndex of selectedFaces) {
        const previous = assignments?.get(faceIndex) ?? null;
        if (previous && sameStudio3DMaterial(previous, snapshot)) continue;
        const key = previous ? regionMaterialKey(previous) : 'original';
        let group = byPreviousMaterial.get(key);
        if (!group) { group = { material: previous, faces: [] }; byPreviousMaterial.set(key, group); }
        group.faces.push(faceIndex);
      }
      for (const group of byPreviousMaterial.values()) {
        changes.push({ mesh, faceIndices: group.faces, before: group.material, after: snapshot });
      }
    }
    const changed = applyRegionMaterialChanges(changes);
    if (changed > 0) rememberRegionMaterialHistory(changes);
    return changed;
  }

  function undoRegionMaterial(): boolean {
    const entry = regionMaterialHistoryRef.current.pop();
    if (!entry) return false;
    regionMaterialHistoryFaceCountRef.current -= entry.changes.reduce((count, change) => count + change.faceIndices.length, 0);
    applyRegionMaterialChanges(entry.changes, true);
    setCanUndoRegionMaterial(regionMaterialHistoryRef.current.length > 0);
    return true;
  }

  function restoreRegionMaterials(): number {
    const changes: RegionMaterialChange[] = [];
    for (const [mesh, assignments] of regionAssignmentsRef.current) {
      const byMaterial = new Map<string, { material: Studio3DMaterial; faces: number[] }>();
      for (const [faceIndex, material] of assignments) {
        const key = regionMaterialKey(material);
        let group = byMaterial.get(key);
        if (!group) { group = { material, faces: [] }; byMaterial.set(key, group); }
        group.faces.push(faceIndex);
      }
      for (const group of byMaterial.values()) changes.push({ mesh, faceIndices: group.faces, before: group.material, after: null });
    }
    const changed = applyRegionMaterialChanges(changes);
    if (changed > 0) rememberRegionMaterialHistory(changes);
    return changed;
  }

  useImperativeHandle(ref, () => ({ applyMaterialToSelectedFaces, undoRegionMaterial, restoreRegionMaterials }));

  useEffect(() => {
    onFaceSelectionState?.({
      selectionMode: faceSelectionMode,
      selectedFaceCount,
      assignedFaceCount: assignedRegionFaceCount,
      canUndoRegionMaterial,
    });
  }, [assignedRegionFaceCount, canUndoRegionMaterial, faceSelectionMode, onFaceSelectionState, selectedFaceCount]);

  useEffect(() => {
    const preview = materialPreview;
    if (!modelLoaded) return;
    const originalMaterials = originalMaterialsRef.current;
    if (preview) {
      const material = new MeshStandardMaterial({
        color: preview.baseColor,
        metalness: preview.metallic,
        roughness: preview.roughness,
        emissive: preview.emissive,
        emissiveIntensity: preview.emissive.toLowerCase() === '#000000' ? 0 : 1,
      });
      previewMaterialRef.current = material;
      for (const mesh of originalMaterials.keys()) mesh.material = material;
    } else {
      previewMaterialRef.current = null;
      for (const [mesh, original] of originalMaterials) mesh.material = original;
    }
    return () => {
      for (const [mesh, original] of originalMaterials) mesh.material = original;
      previewMaterialRef.current?.dispose();
      previewMaterialRef.current = null;
    };
  }, [materialPreview, modelLoaded]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let renderer: WebGLRenderer;
    try {
      renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'high-performance' });
    } catch {
      const message = 'O visualizador 3D não conseguiu inicializar WebGL nesta sessão do WebView.';
      setViewerError(message);
      onError(message);
      return;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setClearColor(0x06111e, 1);
    const scene = new Scene();
    scene.background = new Color(0x06111e);
    const camera = new PerspectiveCamera(42, 1, 0.01, 1000);
    camera.position.set(2, 1.5, 2);
    scene.add(new AmbientLight(0xffffff, 1.7));
    const key = new DirectionalLight(0xffffff, 2.4);
    key.position.set(4, 7, 5);
    scene.add(key);
    const fill = new DirectionalLight(0x54cbed, 1.0);
    fill.position.set(-4, 2, -3);
    scene.add(fill);
    const grid = new GridHelper(10, 20, 0x1d5670, 0x14364b);
    grid.position.y = 0;
    scene.add(grid);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.target.set(0, 0, 0);
    controlsRef.current = controls;
    rendererRef.current = renderer;
    sceneRef.current = scene;
    cameraRef.current = camera;

    const resize = () => {
      const width = Math.max(canvas.clientWidth, 1);
      const height = Math.max(canvas.clientHeight, 1);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    observer?.observe(canvas);
    resize();
    let animationFrame = 0;
    const renderFrame = () => {
      controls.update();
      renderer.render(scene, camera);
      animationFrame = requestAnimationFrame(renderFrame);
    };
    renderFrame();
    return () => {
      cancelAnimationFrame(animationFrame);
      observer?.disconnect();
      controls.dispose();
      const loaded = modelRootRef.current;
      if (loaded) {
        disposeFaceHighlights(faceHighlightsRef.current);
        disposeRegionMaterialHighlights(regionMaterialHighlightsRef.current);
        disposeRegionMaterialHighlights(paintEvidenceHighlightsRef.current);
        disposeRegionMaterialHighlights(topologyProposalHighlightsRef.current);
        disposeObject(loaded);
      }
      modelRootRef.current = null;
      originalMaterialsRef.current.clear();
      selectableMeshesRef.current = [];
      spatialIndicesRef.current.clear();
      selectedFacesRef.current.clear();
      regionAssignmentsRef.current.clear();
      regionMaterialHistoryRef.current = [];
      regionMaterialHistoryFaceCountRef.current = 0;
      selectionHistoryRef.current = [];
      selectionHistoryFaceCountRef.current = 0;
      renderer.dispose();
      rendererRef.current = null;
      cameraRef.current = null;
      controlsRef.current = null;
      sceneRef.current = null;
      scene.clear();
    };
  }, [onError]);

  useEffect(() => {
    const controls = controlsRef.current;
    if (controls) controls.enabled = !faceSelectionEnabled || faceSelectionMode === 'navigate';
    const canvas = canvasRef.current;
    if (canvas) canvas.style.cursor = faceSelectionEnabled && faceSelectionMode === 'select' ? 'crosshair' : '';
  }, [faceSelectionEnabled, faceSelectionMode]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    let active = true;
    const previous = modelRootRef.current;
    clearComponentHierarchy();
    sourceSceneRef.current = null;
    nodeInventoryRef.current = null;
    originalNodeStatesRef.current = new Map();
    onSceneNodesRef.current?.([]);
    onComponentBindingErrorRef.current?.(null);
    if (previous) {
      scene.remove(previous);
      disposeFaceHighlights(faceHighlightsRef.current);
      disposeRegionMaterialHighlights(regionMaterialHighlightsRef.current);
      disposeRegionMaterialHighlights(paintEvidenceHighlightsRef.current);
      disposeRegionMaterialHighlights(topologyProposalHighlightsRef.current);
      disposeObject(previous);
      modelRootRef.current = null;
      originalMaterialsRef.current.clear();
    }
    selectableMeshesRef.current = [];
    spatialIndicesRef.current.clear();
    selectedFacesRef.current.clear();
    regionAssignmentsRef.current.clear();
    regionMaterialHistoryRef.current = [];
    regionMaterialHistoryFaceCountRef.current = 0;
    selectionHistoryRef.current = [];
    selectionHistoryFaceCountRef.current = 0;
    selectedFaceCountRef.current = 0;
    setSelectedFaceCount(0);
    assignedRegionFaceCountRef.current = 0;
    setAssignedRegionFaceCount(0);
    setCanUndoFaceSelection(false);
    setCanUndoRegionMaterial(false);
    setFaceIndexStatus('idle');
    setModelLoaded(false);
    setTopologyProposal(null);
    setViewerError(null);
    onError(null);
    onInspection({ meshCount: 0, vertices: 0, triangles: 0, materialCount: 0, meshesWithUv: 0, meshesWithoutUv: 0,
      meshesWithNormals: 0, meshesWithVertexColors: 0, textureCount: 0, connectedParts: 0, boundaryEdges: 0,
      nonManifoldEdges: 0, degenerateTriangles: 0, topologyAnalysis: 'complete', skinnedMeshes: 0, bones: 0, animations: 0, bounds: [0, 0, 0] });
    let bytes: ArrayBuffer;
    try { bytes = decodeModelAssetDataUrl(model); }
    catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setViewerError(message);
      onError(message);
      return;
    }
    const loader = new GLTFLoader();
    loader.parse(bytes, '', (gltf) => {
      if (!active) {
        disposeObject(gltf.scene);
        return;
      }
      let inventory: Studio3DGeometryNodeInventory;
      let originalNodeStates: Map<string, Studio3DOriginalNodeState>;
      let embeddedRoundTrip: RestoredStudio3DGlbMetadata | null;
      try {
        embeddedRoundTrip = restoreStudio3DGlbRoundTripScene(gltf.scene);
        const inspectedNodes = inspectStudio3DGeometryNodes(gltf.scene, model.assetId ?? null);
        inventory = gltf.animations.length === 0 ? inspectedNodes : {
          ...inspectedNodes,
          bindings: inspectedNodes.bindings.map((node) => node.assignable
            ? { ...node, assignable: false, reason: 'O GLB contém animações; reparentar nós poderia quebrar os canais existentes.' }
            : node),
        };
        originalNodeStates = captureStudio3DGeometryNodeStates(inventory);
      } catch (reason) {
        disposeObject(gltf.scene);
        const message = reason instanceof Error ? reason.message : String(reason);
        setViewerError(message);
        onError(message);
        return;
      }
      const bounds = new Box3().setFromObject(gltf.scene);
      if (bounds.isEmpty()) {
        disposeObject(gltf.scene);
        const message = 'O arquivo foi carregado, mas não contém geometria 3D visível.';
        setViewerError(message);
        onError(message);
        return;
      }
      const center = bounds.getCenter(new Vector3());
      const size = bounds.getSize(new Vector3());
      const maxDimension = Math.max(size.x, size.y, size.z, 0.001);
      const normalized = new Group();
      normalized.add(gltf.scene);
      gltf.scene.position.sub(center);
      normalized.scale.setScalar(2 / maxDimension);
      const normalizedBounds = new Box3().setFromObject(normalized);
      normalized.position.y = -normalizedBounds.min.y;
      sourceSceneRef.current = gltf.scene;
      nodeInventoryRef.current = inventory;
      originalNodeStatesRef.current = originalNodeStates;
      normalized.traverse((node) => {
        if (node instanceof Mesh) {
          originalMaterialsRef.current.set(node, node.material);
          selectableMeshesRef.current.push(node);
        }
      });
      modelRootRef.current = normalized;
      scene.add(normalized);
      onSceneNodesRef.current?.(inventory.bindings);
      onEmbeddedRoundTripMetadataRef.current?.(embeddedRoundTrip);
      setModelLoaded(true);
      onInspection(inspectModel3DScene(gltf.scene, gltf.animations));
      requestAnimationFrame(fitModel);
    }, (reason) => {
      if (!active) return;
      const message = `Falha ao carregar ${model.filename}: ${reason instanceof Error ? reason.message : String(reason)}`;
      setViewerError(message);
      onError(message);
    });
    return () => { active = false; };
  }, [fitModel, model.dataUrl, model.filename, model.mime, onError, onInspection]);

  useEffect(() => {
    const scene = sourceSceneRef.current;
    const inventory = nodeInventoryRef.current;
    if (!scene || !inventory || !modelLoaded) return;
    const structureSignature = JSON.stringify(componentDefinitions.map((component) => ({
      id: component.id,
      parentComponentId: component.parentComponentId,
      geometryNodeIds: component.geometryNodeIds,
    })));
    if (componentHierarchyRef.current && componentStructureSignatureRef.current === structureSignature) {
      try {
        updateStudio3DComponentHierarchy(componentHierarchyRef.current, componentDefinitions);
        spatialIndicesRef.current.clear();
        setFaceIndexStatus('idle');
        setComponentTransformRevision((revision) => revision + 1);
        onComponentBindingErrorRef.current?.(null);
      } catch (reason) {
        clearComponentHierarchy();
        onComponentBindingErrorRef.current?.(reason instanceof Error ? reason.message : String(reason));
      }
      return;
    }
    clearComponentHierarchy();
    if (componentDefinitions.length === 0) {
      setComponentTransformRevision((revision) => revision + 1);
      onComponentBindingErrorRef.current?.(null);
      return;
    }
    try {
      componentHierarchyRef.current = buildStudio3DComponentHierarchy(scene, inventory, componentDefinitions, model.assetId);
      componentStructureSignatureRef.current = structureSignature;
      spatialIndicesRef.current.clear();
      setFaceIndexStatus('idle');
      setComponentTransformRevision((revision) => revision + 1);
      onComponentBindingErrorRef.current?.(null);
    } catch (reason) {
      clearComponentHierarchy();
      onComponentBindingErrorRef.current?.(reason instanceof Error ? reason.message : String(reason));
    }
  }, [componentDefinitions, model.assetId, modelLoaded]);

  useEffect(() => {
    disposeRegionMaterialHighlights(paintEvidenceHighlightsRef.current);
    if (!modelLoaded || !faceEvidenceOverlay) {
      onFaceEvidenceError?.(null);
      return;
    }
    if (!model.assetId || model.assetId.toLowerCase() !== faceEvidenceOverlay.target.sha256.toLowerCase()) {
      const message = 'A prévia semântica foi bloqueada: o GLB exibido não corresponde ao SHA-256 selecionado para o vínculo.';
      onFaceEvidenceError?.(message);
      return;
    }
    const meshes = selectableMeshesRef.current;
    const runtimeMeshFaceCounts = meshes.map((mesh) => {
      const position = mesh.geometry.getAttribute('position');
      return Math.floor((mesh.geometry.index?.count ?? position?.count ?? 0) / 3);
    });
    if (runtimeMeshFaceCounts.length !== faceEvidenceOverlay.target.meshFaceCounts.length
      || runtimeMeshFaceCounts.some((count, meshIndex) => count !== faceEvidenceOverlay.target.meshFaceCounts[meshIndex])
      || faceEvidenceOverlay.faceStatesByMesh.length !== runtimeMeshFaceCounts.length
      || faceEvidenceOverlay.faceStatesByMesh.some((states, meshIndex) => states.length !== runtimeMeshFaceCounts[meshIndex])) {
      const message = 'A prévia semântica foi bloqueada: a estrutura/contagem de faces por malha não corresponde aos mapas 5B.1.1; nenhum faceId foi aplicado.';
      onFaceEvidenceError?.(message);
      return;
    }

    const styles: ReadonlyArray<{ key: 'candidate' | 'protected' | 'unknown'; color: number; opacity: number }> = [
      { key: 'candidate', color: 0xff8a32, opacity: 0.72 },
      { key: 'protected', color: 0xef5350, opacity: 0.62 },
      { key: 'unknown', color: 0xffd166, opacity: 0.2 },
    ];
    const visibleStates = faceEvidenceVisibility ?? { candidate: true, protected: true, unknown: true };
    const overlays = new Map<Mesh, Map<string, MeshFaceHighlight>>();
    const addEvidenceOverlay = (mesh: Mesh, key: string, faceIds: number[], color: number, opacity: number) => {
      if (faceIds.length === 0) return;
      const material = new MeshBasicMaterial({
        color, side: DoubleSide, transparent: true, opacity, depthWrite: false,
        polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3,
      });
      const highlight = createFaceHighlight(mesh, material);
      if (!highlight) { material.dispose(); return; }
      updateFaceHighlight(mesh, highlight, { added: faceIds, removed: [] });
      const meshOverlays = overlays.get(mesh) ?? new Map<string, MeshFaceHighlight>();
      meshOverlays.set(key, highlight);
      overlays.set(mesh, meshOverlays);
    };

    for (let meshIndex = 0; meshIndex < meshes.length; meshIndex += 1) {
      const mesh = meshes[meshIndex];
      const states = faceEvidenceOverlay.faceStatesByMesh[meshIndex];
      if (!mesh || !states) continue;
      const faces = visiblePaintFaceIds(states, visibleStates);
      for (const style of styles) addEvidenceOverlay(mesh, style.key, faces[style.key], style.color, style.opacity);
    }
    paintEvidenceHighlightsRef.current = overlays;
    onFaceEvidenceError?.(null);
    return () => disposeRegionMaterialHighlights(overlays);
  }, [faceEvidenceOverlay, faceEvidenceVisibility, model.assetId, modelLoaded, onFaceEvidenceError]);

  useEffect(() => {
    setTopologyProposal(null);
    onFaceTopologyProposal?.(null);
    onFaceTopologyError?.(null);
    if (!modelLoaded || !faceEvidenceOverlay || !faceTopologyEvidence) return;
    let active = true;
    const timer = window.setTimeout(() => {
      try {
        const proposal = proposeConnectedEngineFaces(selectableMeshesRef.current, faceEvidenceOverlay, faceTopologyEvidence);
        if (!active) return;
        setTopologyProposal(proposal);
        onFaceTopologyProposal?.(proposal);
      } catch (reason) {
        if (!active) return;
        setTopologyProposal(null);
        onFaceTopologyError?.(reason instanceof Error ? reason.message : String(reason));
      }
    }, 0);
    return () => { active = false; window.clearTimeout(timer); };
  }, [faceEvidenceOverlay, faceTopologyEvidence, modelLoaded, onFaceTopologyError, onFaceTopologyProposal]);

  useEffect(() => {
    disposeRegionMaterialHighlights(topologyProposalHighlightsRef.current);
    if (!modelLoaded || !topologyProposal || !faceTopologyProposalVisible) return;
    if (!model.assetId || topologyProposal.sourceAssetSha256.toLowerCase() !== model.assetId.toLowerCase()) return;
    if (topologyProposal.meshFaceCounts.length !== selectableMeshesRef.current.length) return;
    const styles = [
      { key: 'multiview-recovered', faceIdsByMesh: topologyProposal.multiviewRecoveredFaceIdsByMesh, color: 0x31d5e7, opacity: 0.76 },
      { key: 'topology-added', faceIdsByMesh: topologyProposal.topologyAddedFaceIdsByMesh.map((faceIds, meshIndex) => {
        const lowSupport = new Set(topologyProposal.lowSupportTopologyFaceIdsByMesh[meshIndex] ?? []);
        return faceIds.filter((faceId) => !lowSupport.has(faceId));
      }), color: 0x8c74ff, opacity: 0.72 },
      { key: 'topology-low-support', faceIdsByMesh: topologyProposal.lowSupportTopologyFaceIdsByMesh, color: 0x4ab6ff, opacity: 0.62 },
      ...(faceTopologyUncertainVisible ? [{ key: 'topology-uncertain', faceIdsByMesh: topologyProposal.uncertainFaceIdsByMesh, color: 0xf0a1ed, opacity: 0.68 }] : []),
    ] as const;
    const overlays = new Map<Mesh, Map<string, MeshFaceHighlight>>();
    for (let meshIndex = 0; meshIndex < selectableMeshesRef.current.length; meshIndex += 1) {
      const mesh = selectableMeshesRef.current[meshIndex];
      const expectedCount = topologyProposal.meshFaceCounts[meshIndex];
      const position = mesh?.geometry.getAttribute('position');
      const faceCount = mesh ? Math.floor((mesh.geometry.index?.count ?? position?.count ?? 0) / 3) : -1;
      if (!mesh || faceCount !== expectedCount) {
        disposeRegionMaterialHighlights(overlays);
        return;
      }
      for (const style of styles) {
        const faceIds = style.faceIdsByMesh[meshIndex] ?? [];
        if (faceIds.length === 0) continue;
        const material = new MeshBasicMaterial({
          color: style.color, side: DoubleSide, transparent: true, opacity: style.opacity, depthWrite: false,
          polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4,
        });
        const highlight = createFaceHighlight(mesh, material);
        if (!highlight) { material.dispose(); continue; }
        updateFaceHighlight(mesh, highlight, { added: faceIds, removed: [] });
        const meshOverlays = overlays.get(mesh) ?? new Map<string, MeshFaceHighlight>();
        meshOverlays.set(style.key, highlight);
        overlays.set(mesh, meshOverlays);
      }
    }
    topologyProposalHighlightsRef.current = overlays;
    return () => disposeRegionMaterialHighlights(overlays);
  }, [faceTopologyProposalVisible, faceTopologyUncertainVisible, model.assetId, modelLoaded, topologyProposal]);

  useEffect(() => {
    if (!faceSelectionEnabled || faceSelectionMode !== 'select' || !modelLoaded) {
      setFaceIndexStatus('idle');
      return;
    }
    if (spatialIndicesRef.current.size > 0) {
      setFaceIndexStatus('ready');
      return;
    }
    let active = true;
    setFaceIndexStatus('building');
    const timeout = window.setTimeout(() => {
      const root = modelRootRef.current;
      if (!root) {
        if (active) setFaceIndexStatus('unavailable');
        return;
      }
      root.updateMatrixWorld(true);
      const indices = new Map<Mesh, Studio3DFaceSpatialIndex>();
      for (const mesh of selectableMeshesRef.current) {
        const index = buildStudio3DFaceSpatialIndex(mesh);
        if (index) indices.set(mesh, index);
      }
      if (!active) return;
      spatialIndicesRef.current = indices;
      setFaceIndexStatus(indices.size > 0 ? 'ready' : 'unavailable');
    }, 20);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [componentTransformRevision, faceSelectionEnabled, faceSelectionMode, modelLoaded]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !faceSelectionEnabled || faceSelectionMode !== 'select'
      || faceIndexStatus !== 'ready' || !modelLoaded) return;
    let stroke: FaceSelectionStroke | null = null;
    let lastProcessedAt = 0;
    const paintAt = (clientX: number, clientY: number) => {
      const bounds = canvas.getBoundingClientRect();
      if (bounds.width <= 0 || bounds.height <= 0) return;
      pointerRef.current.set(
        ((clientX - bounds.left) / bounds.width) * 2 - 1,
        -((clientY - bounds.top) / bounds.height) * 2 + 1,
      );
      const camera = cameraRef.current;
      if (!camera) return;
      raycasterRef.current.setFromCamera(pointerRef.current, camera);
      const intersection = raycasterRef.current.intersectObjects(selectableMeshesRef.current, false)
        .find((candidate) => candidate.faceIndex !== undefined && candidate.faceIndex !== null && candidate.object instanceof Mesh);
      if (!intersection || intersection.faceIndex === undefined || intersection.faceIndex === null) return;
      const mesh = intersection.object as Mesh;
      const spatialIndex = spatialIndicesRef.current.get(mesh);
      if (!spatialIndex) return;
      const faces = studio3dFacesWithinBrush(spatialIndex, intersection.point, faceBrushRadius, intersection.faceIndex);
      applyFaceSelection(mesh, faces, stroke?.action ?? faceSelectionAction, stroke ?? undefined);
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      stroke = { action: faceSelectionAction, changes: new Map(), lastX: event.clientX, lastY: event.clientY, lastPaintAt: event.timeStamp };
      try { canvas.setPointerCapture(event.pointerId); } catch { /* WebView sem suporte ao capture mantém o clique local. */ }
      paintAt(event.clientX, event.clientY);
    };
    const pointerMove = (event: PointerEvent) => {
      if (!stroke) return;
      event.preventDefault();
      event.stopPropagation();
      const distance = Math.hypot(event.clientX - stroke.lastX, event.clientY - stroke.lastY);
      if (distance < 7 || event.timeStamp - lastProcessedAt < 24) return;
      lastProcessedAt = event.timeStamp;
      stroke.lastX = event.clientX;
      stroke.lastY = event.clientY;
      paintAt(event.clientX, event.clientY);
    };
    const pointerUp = (event: PointerEvent) => {
      if (!stroke) return;
      event.preventDefault();
      try { canvas.releasePointerCapture(event.pointerId); } catch { /* Capture may have ended with the WebView event. */ }
      finishFaceSelectionStroke(stroke);
      stroke = null;
    };
    canvas.addEventListener('pointerdown', pointerDown);
    canvas.addEventListener('pointermove', pointerMove);
    canvas.addEventListener('pointerup', pointerUp);
    canvas.addEventListener('pointercancel', pointerUp);
    return () => {
      canvas.removeEventListener('pointerdown', pointerDown);
      canvas.removeEventListener('pointermove', pointerMove);
      canvas.removeEventListener('pointerup', pointerUp);
      canvas.removeEventListener('pointercancel', pointerUp);
      if (stroke) finishFaceSelectionStroke(stroke);
      stroke = null;
    };
  }, [faceBrushRadius, faceIndexStatus, faceSelectionAction, faceSelectionEnabled, faceSelectionMode, modelLoaded]);

  useEffect(() => {
    for (const [mesh, original] of originalMaterialsRef.current) {
      for (const material of Array.isArray(original) ? original : [original]) {
        if ('wireframe' in material) {
          (material as Material & { wireframe: boolean }).wireframe = wireframe;
          material.needsUpdate = true;
        }
      }
      mesh.material = previewMaterialRef.current ?? original;
    }
  }, [wireframe]);

  function zoom(direction: -1 | 1) {
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!camera || !controls) return;
    const offset = camera.position.clone().sub(controls.target).multiplyScalar(direction === 1 ? 0.8 : 1.25);
    camera.position.copy(controls.target).add(offset);
    controls.update();
  }

  return <div className={faceSelectionEnabled ? 'model3d-viewer model3d-viewer--face-selection-enabled' : 'model3d-viewer'} data-face-selection-index={faceSelectionEnabled ? faceIndexStatus : undefined} role="region" aria-label={`Visualizador 3D de ${model.filename}`}>
    <canvas ref={canvasRef} className="model3d-viewer__canvas" aria-label="Modelo 3D; arraste para girar e use a roda do mouse para aproximar" />
    <div className="model3d-viewer__toolbar" role="group" aria-label="Controles do visualizador 3D">
      <button type="button" className="icon-button" aria-label="Aproximar modelo 3D" title="Aproximar" onClick={() => zoom(1)}><ArrowUp size={13} /></button>
      <button type="button" className="icon-button" aria-label="Afastar modelo 3D" title="Afastar" onClick={() => zoom(-1)}><ArrowDown size={13} /></button>
      <button type="button" className="icon-button" aria-label="Centralizar modelo 3D" title="Centralizar e ajustar enquadramento" onClick={fitModel}><RotateCcw size={13} /></button>
      <button type="button" className={wireframe ? 'icon-button model3d-viewer__toggle model3d-viewer__toggle--active' : 'icon-button model3d-viewer__toggle'} aria-label={wireframe ? 'Alternar para visualização sólida' : 'Alternar para wireframe'} aria-pressed={wireframe} title={wireframe ? 'Visualização sólida' : 'Wireframe'} onClick={() => setWireframe((current) => !current)}><Scan size={13} /></button>
    </div>
    {faceSelectionEnabled && <div className="model3d-viewer__selection-tools" role="group" aria-label="Seleção manual de faces">
      <div className="model3d-viewer__selection-modes" role="group" aria-label="Modo do visualizador">
        <button type="button" aria-pressed={faceSelectionMode === 'navigate'} onClick={() => setFaceSelectionMode('navigate')}><MousePointer2 size={14} /> Navegar</button>
        <button type="button" aria-pressed={faceSelectionMode === 'select'} disabled={!modelLoaded}
          onClick={() => setFaceSelectionMode('select')}><Paintbrush size={14} /> Selecionar faces</button>
      </div>
      {faceSelectionMode === 'select' && <>
        <div className="model3d-viewer__selection-brush" role="group" aria-label="Ação do pincel de seleção">
          <button type="button" aria-pressed={faceSelectionAction === 'add'} onClick={() => setFaceSelectionAction('add')}>Adicionar</button>
          <button type="button" aria-pressed={faceSelectionAction === 'remove'} onClick={() => setFaceSelectionAction('remove')}>Remover</button>
          <label><span>Pincel · {faceBrushRadius.toFixed(2)}</span><input aria-label="Tamanho do pincel de faces" type="range" min="0.04" max="0.45" step="0.01" value={faceBrushRadius} onChange={(event) => setFaceBrushRadius(Number(event.currentTarget.value))} /></label>
        </div>
        {faceIndexStatus === 'building' && <span className="model3d-viewer__selection-status" role="status">Preparando seleção para a geometria atual…</span>}
        {faceIndexStatus === 'unavailable' && <span className="model3d-viewer__selection-status" role="status">Este modelo não possui faces selecionáveis.</span>}
      </>}
      <span className="model3d-viewer__selection-count" role="status" aria-label="Faces selecionadas" aria-live="polite">{selectedFaceCount.toLocaleString('pt-BR')} faces selecionadas</span>
      <div className="model3d-viewer__selection-actions">
        <button type="button" aria-label="Desfazer seleção de faces" title="Desfazer última pincelada" disabled={!canUndoFaceSelection} onClick={undoFaceSelection}><Undo2 size={14} /> Desfazer</button>
        <button type="button" aria-label="Limpar seleção de faces" title="Limpar todas as faces" disabled={selectedFaceCount === 0} onClick={clearFaceSelection}>Limpar</button>
      </div>
    </div>}
    {viewerError && <p className="model3d-viewer__error" role="alert">{viewerError}</p>}
    {!modelLoaded && !viewerError && <div className="model3d-viewer__loading" role="status"><Box size={28} /><span>Carregando modelo local…</span></div>}
    <span className="model3d-viewer__mode"><Square size={9} /> {wireframe ? 'WIREFRAME' : 'SÓLIDO'}</span>
  </div>;
});
