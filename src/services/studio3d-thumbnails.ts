import { AmbientLight, Box3, Color, DirectionalLight, Group, Mesh, PerspectiveCamera, Scene, Sphere, Texture, WebGLRenderer } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const CACHE_LIMIT = 12;
const THUMBNAIL_WIDTH = 180;
const THUMBNAIL_HEIGHT = 116;
const cache = new Map<string, string>();
const pending = new Map<string, Promise<string>>();
let renderQueue = Promise.resolve();
let renderer: WebGLRenderer | null = null;
let activeRendererConsumers = 0;

function disposeRendererWhenIdle(): Promise<void> {
  const operation = renderQueue.then(() => {
    if (activeRendererConsumers > 0 || !renderer) return;
    const current = renderer;
    renderer = null;
    current.dispose();
    current.forceContextLoss();
  });
  renderQueue = operation.then(() => undefined, () => undefined);
  return operation;
}

export function retainStudio3DThumbnailRenderer(): () => Promise<void> {
  activeRendererConsumers += 1;
  let active = true;
  return () => {
    if (!active) return Promise.resolve();
    active = false;
    activeRendererConsumers = Math.max(0, activeRendererConsumers - 1);
    return activeRendererConsumers === 0 ? disposeRendererWhenIdle() : Promise.resolve();
  };
}

function remember(assetId: string, dataUrl: string): void {
  cache.delete(assetId);
  cache.set(assetId, dataUrl);
  if (cache.size > CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest) cache.delete(oldest);
  }
}

function disposeModel(root: Group): void {
  const disposedTextures = new Set<Texture>();
  root.traverse((node) => {
    if (!(node instanceof Mesh)) return;
    node.geometry.dispose();
    for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
      for (const value of Object.values(material)) {
        if (!(value instanceof Texture) || disposedTextures.has(value)) continue;
        disposedTextures.add(value);
        const image = value.image;
        if (typeof ImageBitmap !== 'undefined' && image instanceof ImageBitmap) image.close();
        value.dispose();
      }
      material.dispose();
    }
  });
}

async function render(assetId: string, bytes: ArrayBuffer): Promise<string> {
  const gltf = await new GLTFLoader().parseAsync(bytes, '');
  const bounds = new Box3().setFromObject(gltf.scene);
  if (bounds.isEmpty()) throw new Error('O GLB não contém geometria visível para a miniatura.');

  const sphere = bounds.getBoundingSphere(new Sphere());
  if (!Number.isFinite(sphere.radius) || sphere.radius <= 0) throw new Error('O GLB tem dimensões inválidas para a miniatura.');
  const scene = new Scene();
  scene.background = new Color(0x071522);
  scene.add(new AmbientLight(0xffffff, 1.8));
  const keyLight = new DirectionalLight(0xffffff, 2.3);
  keyLight.position.set(3, 5, 4);
  scene.add(keyLight);
  const fillLight = new DirectionalLight(0x55cdeb, 1.1);
  fillLight.position.set(-3, 1, -4);
  scene.add(fillLight);

  const root = new Group();
  root.add(gltf.scene);
  root.position.sub(sphere.center);
  scene.add(root);
  const camera = new PerspectiveCamera(35, THUMBNAIL_WIDTH / THUMBNAIL_HEIGHT, Math.max(sphere.radius / 1000, 0.001), sphere.radius * 100);
  camera.position.set(sphere.radius * 2.6, sphere.radius * 1.65, sphere.radius * 2.6);
  camera.lookAt(0, 0, 0);

  try {
    if (!renderer) {
      const canvas = document.createElement('canvas');
      renderer = new WebGLRenderer({ canvas, antialias: true, alpha: false, powerPreference: 'low-power' });
      renderer.setPixelRatio(1);
      renderer.setSize(THUMBNAIL_WIDTH, THUMBNAIL_HEIGHT, false);
      renderer.setClearColor(0x071522, 1);
    }
    renderer.render(scene, camera);
    const preview = renderer.domElement.toDataURL('image/png');
    if (!preview.startsWith('data:image/png;base64,')) throw new Error('Não foi possível criar a miniatura do GLB.');
    remember(assetId, preview);
    return preview;
  } finally {
    disposeModel(root);
    scene.clear();
  }
}

export function getStudio3DThumbnail(assetId: string): string | null {
  const cached = cache.get(assetId);
  if (!cached) return null;
  cache.delete(assetId);
  cache.set(assetId, cached);
  return cached;
}

export function forgetStudio3DThumbnail(assetId: string): void {
  cache.delete(assetId);
}

export function renderStudio3DThumbnail(assetId: string, bytes: ArrayBuffer): Promise<string> {
  const cached = getStudio3DThumbnail(assetId);
  if (cached) return Promise.resolve(cached);
  const existing = pending.get(assetId);
  if (existing) return existing;

  const operation = renderQueue.then(() => render(assetId, bytes));
  renderQueue = operation.then(() => undefined, () => undefined);
  pending.set(assetId, operation);
  void operation.then(() => pending.delete(assetId), () => pending.delete(assetId));
  return operation;
}
