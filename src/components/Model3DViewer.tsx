import { ArrowDown, ArrowUp, Box, RotateCcw, Scan, Square } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AmbientLight, Box3, Color, DirectionalLight, GridHelper, Group, Mesh,
  PerspectiveCamera, Scene, Skeleton, Sphere, Texture, Vector3, WebGLRenderer,
} from 'three';
import type { AnimationClip, Material, Object3D, SkinnedMesh } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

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
}

const MAX_MODEL_BYTES = 64 * 1024 * 1024;
const MAX_TOPOLOGY_TRIANGLES = 250_000;

interface MeshTopology {
  connectedParts: number;
  boundaryEdges: number;
  nonManifoldEdges: number;
  degenerateTriangles: number;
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

export function Model3DViewer({ model, onInspection, onError }: {
  model: Model3DAssetInput;
  onInspection: (inspection: Model3DInspection) => void;
  onError: (message: string | null) => void;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const sceneRef = useRef<Scene | null>(null);
  const cameraRef = useRef<PerspectiveCamera | null>(null);
  const rendererRef = useRef<WebGLRenderer | null>(null);
  const controlsRef = useRef<OrbitControls | null>(null);
  const modelRootRef = useRef<Object3D | null>(null);
  const originalMaterialsRef = useRef(new Map<Mesh, Material | Material[]>());
  const [wireframe, setWireframe] = useState(false);
  const [modelLoaded, setModelLoaded] = useState(false);
  const [viewerError, setViewerError] = useState<string | null>(null);

  const fitModel = useCallback(() => {
    const root = modelRootRef.current;
    const camera = cameraRef.current;
    const controls = controlsRef.current;
    if (!root || !camera || !controls) return;
    const bounds = new Box3().setFromObject(root);
    const sphere = bounds.getBoundingSphere(new Sphere());
    const radius = Math.max(sphere.radius, 0.25);
    camera.near = Math.max(radius / 1000, 0.001);
    camera.far = radius * 100;
    camera.position.set(radius * 2.8, radius * 1.8, radius * 2.8);
    camera.updateProjectionMatrix();
    controls.target.copy(sphere.center);
    controls.minDistance = radius * 0.15;
    controls.maxDistance = radius * 15;
    controls.update();
  }, []);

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
      if (loaded) disposeObject(loaded);
      modelRootRef.current = null;
      originalMaterialsRef.current.clear();
      renderer.dispose();
      rendererRef.current = null;
      cameraRef.current = null;
      controlsRef.current = null;
      sceneRef.current = null;
      scene.clear();
    };
  }, [onError]);

  useEffect(() => {
    const scene = sceneRef.current;
    if (!scene) return;
    let active = true;
    const previous = modelRootRef.current;
    if (previous) {
      scene.remove(previous);
      disposeObject(previous);
      modelRootRef.current = null;
      originalMaterialsRef.current.clear();
    }
    setModelLoaded(false);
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
      normalized.traverse((node) => {
        if (node instanceof Mesh) originalMaterialsRef.current.set(node, node.material);
      });
      modelRootRef.current = normalized;
      scene.add(normalized);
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
    for (const [mesh, original] of originalMaterialsRef.current) {
      for (const material of Array.isArray(original) ? original : [original]) {
        if ('wireframe' in material) {
          (material as Material & { wireframe: boolean }).wireframe = wireframe;
          material.needsUpdate = true;
        }
      }
      mesh.material = original;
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

  return <div className="model3d-viewer" role="region" aria-label={`Visualizador 3D de ${model.filename}`}>
    <canvas ref={canvasRef} className="model3d-viewer__canvas" aria-label="Modelo 3D; arraste para girar e use a roda do mouse para aproximar" />
    <div className="model3d-viewer__toolbar" role="group" aria-label="Controles do visualizador 3D">
      <button type="button" className="icon-button" aria-label="Aproximar modelo 3D" title="Aproximar" onClick={() => zoom(1)}><ArrowUp size={13} /></button>
      <button type="button" className="icon-button" aria-label="Afastar modelo 3D" title="Afastar" onClick={() => zoom(-1)}><ArrowDown size={13} /></button>
      <button type="button" className="icon-button" aria-label="Centralizar modelo 3D" title="Centralizar e ajustar enquadramento" onClick={fitModel}><RotateCcw size={13} /></button>
      <button type="button" className={wireframe ? 'icon-button model3d-viewer__toggle model3d-viewer__toggle--active' : 'icon-button model3d-viewer__toggle'} aria-label={wireframe ? 'Alternar para visualização sólida' : 'Alternar para wireframe'} aria-pressed={wireframe} title={wireframe ? 'Visualização sólida' : 'Wireframe'} onClick={() => setWireframe((current) => !current)}><Scan size={13} /></button>
    </div>
    {viewerError && <p className="model3d-viewer__error" role="alert">{viewerError}</p>}
    {!modelLoaded && !viewerError && <div className="model3d-viewer__loading" role="status"><Box size={28} /><span>Carregando modelo local…</span></div>}
    <span className="model3d-viewer__mode"><Square size={9} /> {wireframe ? 'WIREFRAME' : 'SÓLIDO'}</span>
  </div>;
}
