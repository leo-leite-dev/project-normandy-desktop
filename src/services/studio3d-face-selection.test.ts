import { BoxGeometry, BufferGeometry, Float32BufferAttribute, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import {
  buildStudio3DFaceSpatialIndex, changeStudio3DFaceSelection, clearStudio3DFaceSelection,
  studio3dFacesWithinBrush, undoStudio3DFaceSelection,
} from './studio3d-face-selection';

describe('seleção manual de faces do Estúdio 3D', () => {
  it('adiciona e remove faces, desfaz operações e limpa a seleção', () => {
    const selected = new Set<number>();
    const added = changeStudio3DFaceSelection(selected, [1, 2, 2, -1], 'add');
    expect([...selected]).toEqual([1, 2]);
    expect(added).toEqual({ added: [1, 2], removed: [] });

    const removed = changeStudio3DFaceSelection(selected, [2], 'remove');
    expect([...selected]).toEqual([1]);
    undoStudio3DFaceSelection(selected, removed);
    expect([...selected]).toEqual([1, 2]);
    undoStudio3DFaceSelection(selected, added);
    expect(selected.size).toBe(0);

    changeStudio3DFaceSelection(selected, [3, 4], 'add');
    const cleared = clearStudio3DFaceSelection(selected);
    expect(cleared.removed).toEqual([3, 4]);
    undoStudio3DFaceSelection(selected, cleared);
    expect([...selected]).toEqual([3, 4]);
  });

  it('limita o pincel por distância espacial e inclui sempre a face atingida', () => {
    const mesh = new Mesh(new BoxGeometry(1, 1, 1), new MeshBasicMaterial());
    mesh.position.set(2, 0, 0);
    mesh.updateMatrixWorld(true);
    const index = buildStudio3DFaceSpatialIndex(mesh, 0.2);
    expect(index).not.toBeNull();
    if (!index) return;

    const hitFace = 0;
    const hitPoint = new Vector3(
      index.centroids[hitFace * 3] ?? 0,
      index.centroids[hitFace * 3 + 1] ?? 0,
      index.centroids[hitFace * 3 + 2] ?? 0,
    );
    expect(studio3dFacesWithinBrush(index, hitPoint, 0, hitFace)).toEqual([hitFace]);
    const brushed = studio3dFacesWithinBrush(index, hitPoint, 1.1, hitFace);
    expect(brushed).toContain(hitFace);
    expect(brushed.length).toBeGreaterThan(1);
    expect(brushed.length).toBeLessThanOrEqual(index.faceCount);
  });

  it('indexa a contagem de 138 mil triângulos sem expandir a geometria de origem', () => {
    const triangleCount = 138_000;
    const positions = new Float32Array(triangleCount * 9);
    for (let face = 0; face < triangleCount; face += 1) {
      const offset = face * 9;
      const x = (face % 300) * 0.02;
      const y = Math.floor(face / 300) * 0.02;
      positions.set([x, y, 0, x + 0.01, y, 0, x, y + 0.01, 0], offset);
    }
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute(positions, 3));
    const mesh = new Mesh(geometry, new MeshBasicMaterial());

    const index = buildStudio3DFaceSpatialIndex(mesh);

    expect(index?.faceCount).toBe(triangleCount);
    expect(geometry.getAttribute('position').count).toBe(triangleCount * 3);
    expect(geometry.index).toBeNull();
  });
});
