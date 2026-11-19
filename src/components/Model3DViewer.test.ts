import { describe, expect, it } from 'vitest';
import { AnimationClip, BoxGeometry, BufferGeometry, Float32BufferAttribute, Group, Mesh, MeshStandardMaterial, Texture } from 'three';
import { decodeModelAssetDataUrl, inspectModel3DScene, model3DCameraFitDistance } from './Model3DViewer';

describe('inspeção local de GLB/GLTF', () => {
  it('enquadra o modelo sem cortes considerando proporção paisagem e retrato', () => {
    const landscapeDistance = model3DCameraFitDistance(2, 42, 1.8);
    const portraitDistance = model3DCameraFitDistance(2, 42, 0.65);
    expect(landscapeDistance).toBeGreaterThan(2);
    expect(portraitDistance).toBeGreaterThan(landscapeDistance);
    expect(model3DCameraFitDistance(0, 42, 1)).toBeGreaterThan(0);
  });

  it('valida MIME/bytes e recusa referências GLTF a arquivos externos', () => {
    const header = new Uint8Array(12);
    header.set([0x67, 0x6c, 0x54, 0x46]);
    const view = new DataView(header.buffer);
    view.setUint32(4, 2, true);
    view.setUint32(8, 12, true);
    const validGlb = `data:model/gltf-binary;base64,${btoa(String.fromCharCode(...header))}`;
    expect(decodeModelAssetDataUrl({ filename: 'asset.glb', mime: 'model/gltf-binary', dataUrl: validGlb }).byteLength).toBe(12);
    expect(() => decodeModelAssetDataUrl({ filename: 'asset.glb', mime: 'image/png', dataUrl: validGlb })).toThrow(/GLB\/GLTF/);

    const externalGltf = { asset: { version: '2.0' }, buffers: [{ uri: 'texture.bin', byteLength: 4 }] };
    const encoded = btoa(JSON.stringify(externalGltf));
    expect(() => decodeModelAssetDataUrl({ filename: 'asset.gltf', mime: 'model/gltf+json', dataUrl: `data:model/gltf+json;base64,${encoded}` })).toThrow(/arquivos externos/);
  });

  it('conta geometria real, materiais, UV, esqueletos/animações e destaca a ausência de rig', () => {
    const root = new Group();
    const material = new MeshStandardMaterial();
    root.add(new Mesh(new BoxGeometry(1, 1, 1), material));
    const noUvGeometry = new BufferGeometry();
    noUvGeometry.setAttribute('position', new Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
    root.add(new Mesh(noUvGeometry, new MeshStandardMaterial()));

    const report = inspectModel3DScene(root, [new AnimationClip('future', 1, [])]);

    expect(report).toMatchObject({
      meshCount: 2, vertices: 27, triangles: 13, materialCount: 2,
      meshesWithUv: 1, meshesWithoutUv: 1, skinnedMeshes: 0, bones: 0, animations: 1,
      connectedParts: 7, boundaryEdges: 27, nonManifoldEdges: 0, degenerateTriangles: 0, topologyAnalysis: 'complete',
      meshesWithNormals: 1, meshesWithVertexColors: 0, textureCount: 0,
    });
    expect(report.bounds).toEqual([1.5, 1.5, 1]);
  });

  it('conta texturas PBR únicas, sem duplicar a mesma textura em slots diferentes', () => {
    const sharedTexture = new Texture();
    const material = new MeshStandardMaterial({
      map: new Texture(),
      metalnessMap: sharedTexture,
      roughnessMap: sharedTexture,
    });

    const report = inspectModel3DScene(new Mesh(new BoxGeometry(), material));

    expect(report.textureCount).toBe(2);
  });

  it('identifica arestas não-manifold, triângulos degenerados e partes desconectadas', () => {
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new Float32BufferAttribute([
      0, 0, 0, 1, 0, 0, 0, 1, 0, 0, -1, 0, 0, 0, 1,
      3, 0, 0, 4, 0, 0, 3, 1, 0,
    ], 3));
    geometry.setIndex([0, 1, 2, 1, 0, 3, 0, 1, 4, 0, 0, 2, 5, 6, 7]);
    const report = inspectModel3DScene(new Mesh(geometry, new MeshStandardMaterial()));
    expect(report).toMatchObject({
      connectedParts: 2, nonManifoldEdges: 1, degenerateTriangles: 1, topologyAnalysis: 'complete',
    });
  });
});
