import { Vector3, type Mesh } from 'three';

export type Studio3DFaceSelectionAction = 'add' | 'remove';

export interface Studio3DFaceSelectionDelta {
  added: number[];
  removed: number[];
}

export interface Studio3DFaceSpatialIndex {
  cellSize: number;
  faceCount: number;
  centroids: Float32Array;
  buckets: Map<string, number[]>;
}

function cellKey(x: number, y: number, z: number): string {
  return `${x},${y},${z}`;
}

export function buildStudio3DFaceSpatialIndex(mesh: Mesh, cellSize = 0.12): Studio3DFaceSpatialIndex | null {
  const position = mesh.geometry.getAttribute('position');
  if (!position || !Number.isFinite(cellSize) || cellSize <= 0) return null;
  const index = mesh.geometry.index;
  const faceCount = Math.floor((index?.count ?? position.count) / 3);
  if (!faceCount) return null;

  mesh.updateWorldMatrix(true, false);
  const centroids = new Float32Array(faceCount * 3);
  const buckets = new Map<string, number[]>();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  for (let faceIndex = 0; faceIndex < faceCount; faceIndex += 1) {
    const offset = faceIndex * 3;
    const aIndex = index ? index.getX(offset) : offset;
    const bIndex = index ? index.getX(offset + 1) : offset + 1;
    const cIndex = index ? index.getX(offset + 2) : offset + 2;
    if (aIndex >= position.count || bIndex >= position.count || cIndex >= position.count) continue;
    a.fromBufferAttribute(position, aIndex).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(position, bIndex).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(position, cIndex).applyMatrix4(mesh.matrixWorld);
    const x = (a.x + b.x + c.x) / 3;
    const y = (a.y + b.y + c.y) / 3;
    const z = (a.z + b.z + c.z) / 3;
    if (![x, y, z].every(Number.isFinite)) continue;
    centroids[offset] = x;
    centroids[offset + 1] = y;
    centroids[offset + 2] = z;
    const key = cellKey(Math.floor(x / cellSize), Math.floor(y / cellSize), Math.floor(z / cellSize));
    const bucket = buckets.get(key);
    if (bucket) bucket.push(faceIndex);
    else buckets.set(key, [faceIndex]);
  }
  return { cellSize, faceCount, centroids, buckets };
}

export function studio3dFacesWithinBrush(
  index: Studio3DFaceSpatialIndex,
  point: Vector3,
  radius: number,
  hitFaceIndex: number,
): number[] {
  if (!Number.isInteger(hitFaceIndex) || hitFaceIndex < 0 || hitFaceIndex >= index.faceCount) return [];
  if (!Number.isFinite(radius) || radius <= 0) return [hitFaceIndex];
  const minX = Math.floor((point.x - radius) / index.cellSize);
  const maxX = Math.floor((point.x + radius) / index.cellSize);
  const minY = Math.floor((point.y - radius) / index.cellSize);
  const maxY = Math.floor((point.y + radius) / index.cellSize);
  const minZ = Math.floor((point.z - radius) / index.cellSize);
  const maxZ = Math.floor((point.z + radius) / index.cellSize);
  const radiusSquared = radius * radius;
  const selected = new Set<number>([hitFaceIndex]);
  for (let x = minX; x <= maxX; x += 1) {
    for (let y = minY; y <= maxY; y += 1) {
      for (let z = minZ; z <= maxZ; z += 1) {
        for (const faceIndex of index.buckets.get(cellKey(x, y, z)) ?? []) {
          const offset = faceIndex * 3;
          const dx = (index.centroids[offset] ?? Infinity) - point.x;
          const dy = (index.centroids[offset + 1] ?? Infinity) - point.y;
          const dz = (index.centroids[offset + 2] ?? Infinity) - point.z;
          if (dx * dx + dy * dy + dz * dz <= radiusSquared) selected.add(faceIndex);
        }
      }
    }
  }
  return [...selected];
}

export function changeStudio3DFaceSelection(
  selected: Set<number>,
  faces: Iterable<number>,
  action: Studio3DFaceSelectionAction,
): Studio3DFaceSelectionDelta {
  const delta: Studio3DFaceSelectionDelta = { added: [], removed: [] };
  for (const faceIndex of faces) {
    if (!Number.isInteger(faceIndex) || faceIndex < 0) continue;
    if (action === 'add' && !selected.has(faceIndex)) {
      selected.add(faceIndex);
      delta.added.push(faceIndex);
    } else if (action === 'remove' && selected.delete(faceIndex)) {
      delta.removed.push(faceIndex);
    }
  }
  return delta;
}

export function undoStudio3DFaceSelection(selected: Set<number>, delta: Studio3DFaceSelectionDelta): void {
  for (const faceIndex of delta.added) selected.delete(faceIndex);
  for (const faceIndex of delta.removed) selected.add(faceIndex);
}

export function clearStudio3DFaceSelection(selected: Set<number>): Studio3DFaceSelectionDelta {
  const delta: Studio3DFaceSelectionDelta = { added: [], removed: [...selected] };
  selected.clear();
  return delta;
}
