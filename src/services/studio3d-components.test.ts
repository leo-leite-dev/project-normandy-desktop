import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, Quaternion, Vector3 } from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it } from 'vitest';
import { validateStudio3DComponentBindings } from './studio3d-asset-contracts';
import {
  buildStudio3DComponentHierarchy, captureStudio3DGeometryNodeStates, createStudio3DComponentDefinition,
  inspectStudio3DGeometryNodes, restoreStudio3DGeometryNodes, studio3DComponentGlobalMatrices,
  reparentStudio3DComponent, updateStudio3DComponentHierarchy,
} from './studio3d-components';
import type { Studio3DComponentDefinition } from '../types';
import type { Studio3DGeometryNodeBinding } from '../types';

function matrixElements(object: Group | Mesh): number[] {
  object.updateWorldMatrix(true, false);
  return [...object.matrixWorld.elements];
}

function expectMatrixClose(actual: readonly number[], expected: readonly number[], precision = 8): void {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((value, index) => expect(value).toBeCloseTo(expected[index]!, precision));
}

function makeFourWheelVehicle(): { scene: Group; meshes: Map<string, Mesh> } {
  const scene = new Group();
  const material = new MeshBasicMaterial();
  const body = new Mesh(new BoxGeometry(4, 1, 2), material);
  body.name = 'body.main';
  body.position.set(0, 0.8, 0);
  scene.add(body);
  const meshes = new Map<string, Mesh>([['body.main', body]]);
  const wheels = [
    ['wheel.front_left', 1.2, 0.3, 1.1],
    ['wheel.front_right', 1.2, 0.3, -1.1],
    ['wheel.rear_left', -1.2, 0.3, 1.1],
    ['wheel.rear_right', -1.2, 0.3, -1.1],
  ] as const;
  for (const [name, x, y, z] of wheels) {
    const wheel = new Mesh(new BoxGeometry(0.8, 0.8, 0.4), material);
    wheel.name = name;
    wheel.position.set(x, y, z);
    scene.add(wheel);
    meshes.set(name, wheel);
  }
  return { scene, meshes };
}

function makeFiveMeshGlb(): Uint8Array {
  const names = ['body.main', 'wheel.front_left', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right'];
  const translations = [[0, 0.8, 0], [1.2, 0.3, 1.1], [1.2, 0.3, -1.1], [-1.2, 0.3, 1.1], [-1.2, 0.3, -1.1]];
  const localPositions = [-0.2, 0, -0.2, 0.2, 0, -0.2, 0, 0.4, 0.2];
  const binary = new Uint8Array(names.length * localPositions.length * Float32Array.BYTES_PER_ELEMENT);
  const binaryView = new DataView(binary.buffer);
  for (let meshIndex = 0; meshIndex < names.length; meshIndex += 1) {
    localPositions.forEach((value, positionIndex) => binaryView.setFloat32((meshIndex * localPositions.length + positionIndex) * 4, value, true));
  }
  const buffers = names.map((_name, index) => ({ buffer: 0, byteOffset: index * 36, byteLength: 36, target: 34962 }));
  const accessors = names.map((_name, index) => ({
    bufferView: index, componentType: 5126, count: 3, type: 'VEC3', min: [-0.2, 0, -0.2], max: [0.2, 0.4, 0.2],
  }));
  const document = {
    asset: { version: '2.0', generator: 'Normandy five-component fixture' },
    scene: 0,
    scenes: [{ nodes: names.map((_name, index) => index) }],
    nodes: names.map((name, index) => ({ name, mesh: index, translation: translations[index] })),
    meshes: names.map((name, index) => ({ name, primitives: [{ attributes: { POSITION: index } }] })),
    buffers: [{ byteLength: binary.length }],
    bufferViews: buffers,
    accessors,
  };
  const json = new TextEncoder().encode(JSON.stringify(document));
  const jsonLength = Math.ceil(json.length / 4) * 4;
  const totalLength = 12 + 8 + jsonLength + 8 + binary.length;
  const glb = new Uint8Array(totalLength);
  const view = new DataView(glb.buffer);
  view.setUint32(0, 0x46546c67, true);
  view.setUint32(4, 2, true);
  view.setUint32(8, totalLength, true);
  view.setUint32(12, jsonLength, true);
  view.setUint32(16, 0x4e4f534a, true);
  glb.fill(0x20, 20, 20 + jsonLength);
  glb.set(json, 20);
  const binaryHeader = 20 + jsonLength;
  view.setUint32(binaryHeader, binary.length, true);
  view.setUint32(binaryHeader + 4, 0x004e4942, true);
  glb.set(binary, binaryHeader + 8);
  return glb;
}

describe('componentes reais de GLB e transforms hierárquicos', () => {
  it('vincula carroceria e quatro rodas por node-path e isola transformação local de cada roda', () => {
    const { scene, meshes } = makeFourWheelVehicle();
    const inventory = inspectStudio3DGeometryNodes(scene);
    const nodeFor = (name: string): Studio3DGeometryNodeBinding & { center: [number, number, number] } => {
      const binding = inventory.bindings.find((node) => node.name === name && node.assignable);
      if (!binding?.center) throw new Error(`Nó de teste não encontrado: ${name}`);
      return { ...binding, center: binding.center };
    };
    const bodyNode = nodeFor('body.main');
    let components: Studio3DComponentDefinition[] = [createStudio3DComponentDefinition({
      id: 'body.main', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id,
      parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [],
    })];
    for (const [id, label] of [
      ['wheel.front_left', 'Roda dianteira esquerda'], ['wheel.front_right', 'Roda dianteira direita'],
      ['wheel.rear_left', 'Roda traseira esquerda'], ['wheel.rear_right', 'Roda traseira direita'],
    ] as const) {
      const node = nodeFor(id);
      components.push(createStudio3DComponentDefinition({
        id, name: label, componentType: 'wheel', geometryNodeId: node.id,
        parentComponentId: 'body.main', nodeCenter: node.center, currentComponents: components,
      }));
    }
    components = components.map((component) => component.id === 'wheel.front_left'
      ? { ...component, motionType: 'rotation', movementAxis: [0, 1, 0] }
      : component);

    expect(components).toHaveLength(5);
    expect(new Set(components.flatMap((component) => component.geometryNodeIds)).size).toBe(5);
    expect(validateStudio3DComponentBindings(components, inventory.bindings)).toBe(true);

    const states = captureStudio3DGeometryNodeStates(inventory);
    const sourceMatrices = new Map([...meshes].map(([name, mesh]) => [name, matrixElements(mesh)]));
    const hierarchy = buildStudio3DComponentHierarchy(scene, inventory, components);
    for (const [name, mesh] of meshes) expectMatrixClose(matrixElements(mesh), sourceMatrices.get(name)!);

    const selected = components.find((component) => component.id === 'wheel.front_left');
    if (!selected) throw new Error('A roda dianteira esquerda não foi criada.');
    const halfAngle = Math.PI / 8;
    const quarterTurn = new Quaternion(0, Math.sin(halfAngle), 0, Math.cos(halfAngle));
    components = components.map((component) => component.id === selected.id ? {
      ...component,
      position: [component.position[0] + 0.25, component.position[1], component.position[2]],
      orientationQuaternion: [quarterTurn.x, quarterTurn.y, quarterTurn.z, quarterTurn.w],
    } : component);
    updateStudio3DComponentHierarchy(hierarchy, components);

    const movedWheel = meshes.get('wheel.front_left');
    if (!movedWheel) throw new Error('A malha da roda selecionada desapareceu.');
    expect(matrixElements(movedWheel)).not.toEqual(sourceMatrices.get('wheel.front_left'));
    for (const name of ['body.main', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right']) {
      const mesh = meshes.get(name);
      if (!mesh) throw new Error(`Malha de teste indisponível: ${name}`);
      expectMatrixClose(matrixElements(mesh), sourceMatrices.get(name)!);
    }

    restoreStudio3DGeometryNodes(inventory, states);
    for (const [name, mesh] of meshes) expectMatrixClose(matrixElements(mesh), sourceMatrices.get(name)!);
    scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      node.geometry.dispose();
    });
  });

  it('rejeita nó inexistente, compartilhado ou com sobreposição ancestral', () => {
    const { scene } = makeFourWheelVehicle();
    const inventory = inspectStudio3DGeometryNodes(scene);
    const body = inventory.bindings.find((node) => node.name === 'body.main' && node.assignable);
    const wheel = inventory.bindings.find((node) => node.name === 'wheel.front_left' && node.assignable);
    if (!body?.center || !wheel?.center) throw new Error('Fixture veicular incompleto.');
    const root = createStudio3DComponentDefinition({ id: 'body', name: 'Carroceria', componentType: 'body', geometryNodeId: body.id, parentComponentId: null, nodeCenter: body.center, currentComponents: [] });
    const child = createStudio3DComponentDefinition({ id: 'wheel', name: 'Roda', componentType: 'wheel', geometryNodeId: wheel.id, parentComponentId: 'body', nodeCenter: wheel.center, currentComponents: [root] });
    expect(validateStudio3DComponentBindings([{ ...root, geometryNodeIds: ['node:missing'] }], inventory.bindings)).toBe(false);
    expect(validateStudio3DComponentBindings([root, { ...child, geometryNodeIds: [body.id] }], inventory.bindings)).toBe(false);
    const ancestor = inventory.bindings.find((node) => node.id === wheel.parentNodeId);
    expect(ancestor).toBeTruthy();
    expect(validateStudio3DComponentBindings([root, { ...child, geometryNodeIds: [ancestor!.id] }], inventory.bindings)).toBe(false);
    scene.traverse((node) => { if (node instanceof Mesh) node.geometry.dispose(); });
  });

  it('calcula transforms globais através da hierarquia', () => {
    const { scene } = makeFourWheelVehicle();
    const inventory = inspectStudio3DGeometryNodes(scene);
    const body = inventory.bindings.find((node) => node.name === 'body.main' && node.assignable);
    const wheel = inventory.bindings.find((node) => node.name === 'wheel.front_left' && node.assignable);
    if (!body?.center || !wheel?.center) throw new Error('Fixture veicular incompleto.');
    const parent = createStudio3DComponentDefinition({ id: 'body', name: 'Carroceria', componentType: 'body', geometryNodeId: body.id, parentComponentId: null, nodeCenter: body.center, currentComponents: [] });
    const child = createStudio3DComponentDefinition({ id: 'wheel', name: 'Roda', componentType: 'wheel', geometryNodeId: wheel.id, parentComponentId: 'body', nodeCenter: wheel.center, currentComponents: [parent] });
    const movedParent = { ...parent, position: [2, 0, 0] as [number, number, number] };
    const matrices = studio3DComponentGlobalMatrices([movedParent, child]);
    const childMatrix = matrices.get('wheel');
    if (!childMatrix) throw new Error('Transform global da roda não foi calculado.');
    const globalOrigin = new Vector3().setFromMatrixPosition(childMatrix);
    expect(globalOrigin.x).toBeCloseTo(2 + child.position[0], 8);
  });

  it('faz bind e round-trip de transforms com um GLB 2.0 real de cinco meshes', async () => {
    const source = makeFiveMeshGlb();
    const sourceBefore = source.slice();
    const gltf = await new GLTFLoader().parseAsync(source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength), '');
    const scene = gltf.scene;
    const assetId = 'd'.repeat(64);
    const inventory = inspectStudio3DGeometryNodes(scene, assetId);
    const nodeFor = (name: string): Studio3DGeometryNodeBinding & { center: [number, number, number] } => {
      const gltfNodeName = name.replaceAll('.', '');
      const node = inventory.bindings.find((candidate) => candidate.name === gltfNodeName && candidate.assignable);
      if (!node?.center) throw new Error(`Node GLB ausente: ${name}; disponíveis: ${inventory.bindings.map((entry) => `${entry.name}[${entry.assignable}]`).join(', ')}`);
      return { ...node, center: node.center };
    };
    const bodyNode = nodeFor('body.main');
    let components = [createStudio3DComponentDefinition({
      id: 'body.main', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id,
      parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [],
    })];
    for (const name of ['wheel.front_left', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right']) {
      const node = nodeFor(name);
      components.push(createStudio3DComponentDefinition({
        id: name, name, componentType: 'wheel', geometryNodeId: node.id,
        parentComponentId: 'body.main', nodeCenter: node.center, currentComponents: components,
      }));
    }
    const loadedMeshes = new Map<string, Mesh>();
    scene.traverse((node) => { if (node instanceof Mesh) loadedMeshes.set(node.name, node); });
    const componentNames = ['body.main', 'wheel.front_left', 'wheel.front_right', 'wheel.rear_left', 'wheel.rear_right'];
    const meshes = new Map(componentNames.map((name) => [name, loadedMeshes.get(name.replaceAll('.', ''))! as Mesh]));
    const hierarchy = buildStudio3DComponentHierarchy(scene, inventory, components, assetId);
    const sourceMatrices = new Map([...meshes].map(([name, mesh]) => [name, mesh.matrixWorld.clone()]));
    const selected = components.find((component) => component.id === 'wheel.front_left');
    if (!selected) throw new Error('Roda-alvo não foi criada.');
    const quarter = Math.PI / 4;
    components = components.map((component) => component.id === selected.id ? {
      ...component,
      position: [component.position[0] + 0.15, component.position[1], component.position[2]],
      orientationQuaternion: [0, Math.sin(quarter / 2), 0, Math.cos(quarter / 2)],
      scale: [1.1, 1, 1],
      pivot: [0.05, 0, 0],
    } : component);
    updateStudio3DComponentHierarchy(hierarchy, components);
    for (const [name, mesh] of meshes) {
      const current = mesh.matrixWorld;
      if (name === 'wheel.front_left') expect(current.equals(sourceMatrices.get(name)!)).toBe(false);
      else expect(current.elements.every((value, index) => Math.abs(value - sourceMatrices.get(name)!.elements[index]!) < 1e-8)).toBe(true);
    }
    expect([...source]).toEqual([...sourceBefore]);
    const states = captureStudio3DGeometryNodeStates(inventory);
    restoreStudio3DGeometryNodes(inventory, states);
    hierarchy.roots.forEach((root) => root.removeFromParent());
    scene.traverse((node) => {
      if (!(node instanceof Mesh)) return;
      node.geometry.dispose();
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) material.dispose();
    });
  });

  it('edita o pai de uma peça preservando sua origem neutra e rejeita ciclos', () => {
    const { scene } = makeFourWheelVehicle();
    const inventory = inspectStudio3DGeometryNodes(scene);
    const nodesByName = new Map(inventory.bindings.filter((node) => node.assignable).map((node) => [node.name, node]));
    const bodyNode = nodesByName.get('body.main');
    const frontLeftNode = nodesByName.get('wheel.front_left');
    const rearRightNode = nodesByName.get('wheel.rear_right');
    if (!bodyNode?.center || !frontLeftNode?.center || !rearRightNode?.center) throw new Error('Fixture de hierarquia incompleto.');
    const body = createStudio3DComponentDefinition({ id: 'body', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id, parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [] });
    const frontLeft = createStudio3DComponentDefinition({ id: 'front-left', name: 'Frontal esquerda', componentType: 'wheel', geometryNodeId: frontLeftNode.id, parentComponentId: 'body', nodeCenter: frontLeftNode.center, currentComponents: [body] });
    const rearRight = createStudio3DComponentDefinition({ id: 'rear-right', name: 'Traseira direita', componentType: 'wheel', geometryNodeId: rearRightNode.id, parentComponentId: 'body', nodeCenter: rearRightNode.center, currentComponents: [body, frontLeft] });
    const reparented = reparentStudio3DComponent([body, frontLeft, rearRight], rearRight.id, frontLeft.id);
    const result = reparented.find((component) => component.id === rearRight.id);
    expect(result?.parentComponentId).toBe(frontLeft.id);
    expect(result?.geometryOrigin).toEqual(rearRight.geometryOrigin);
    const matrices = studio3DComponentGlobalMatrices(reparented);
    const globalOrigin = new Vector3().setFromMatrixPosition(matrices.get(rearRight.id)!);
    expect(globalOrigin.toArray()).toEqual(rearRightNode.center);
    expect(() => reparentStudio3DComponent([body, frontLeft, rearRight], body.id, rearRight.id)).toThrow(/descendente/);
  });

  it('aplica o pivô e a escala do pai às peças-filho na mesma transformação global', () => {
    const { scene, meshes } = makeFourWheelVehicle();
    const inventory = inspectStudio3DGeometryNodes(scene);
    const nodesByName = new Map(inventory.bindings.filter((node) => node.assignable).map((node) => [node.name, node]));
    const bodyNode = nodesByName.get('body.main');
    const wheelNode = nodesByName.get('wheel.front_left');
    if (!bodyNode?.center || !wheelNode?.center) throw new Error('Fixture veicular incompleto.');
    const body = createStudio3DComponentDefinition({ id: 'body', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id, parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [] });
    const wheel = createStudio3DComponentDefinition({ id: 'wheel', name: 'Roda dianteira', componentType: 'wheel', geometryNodeId: wheelNode.id, parentComponentId: 'body', nodeCenter: wheelNode.center, currentComponents: [body] });
    const halfAngle = Math.PI / 4;
    const parentTransform = {
      ...body,
      position: [body.position[0] + 0.2, body.position[1], body.position[2]] as [number, number, number],
      orientationQuaternion: [0, Math.sin(halfAngle), 0, Math.cos(halfAngle)] as [number, number, number, number],
      scale: [1.2, 1, 1] as [number, number, number],
      pivot: [0.25, 0.1, 0] as [number, number, number],
    };
    const definitions = [parentTransform, wheel];
    const states = captureStudio3DGeometryNodeStates(inventory);
    const hierarchy = buildStudio3DComponentHierarchy(scene, inventory, definitions);
    scene.updateMatrixWorld(true);
    const expectedMatrix = studio3DComponentGlobalMatrices(definitions).get('wheel');
    const mesh = meshes.get('wheel.front_left');
    if (!expectedMatrix || !mesh) throw new Error('Transform global ou roda não foi criado.');
    const expectedCenter = new Vector3().setFromMatrixPosition(expectedMatrix);
    const actualCenter = new Box3().setFromObject(mesh).getCenter(new Vector3());
    expect(actualCenter.distanceTo(expectedCenter)).toBeLessThan(1e-6);
    restoreStudio3DGeometryNodes(inventory, states);
    hierarchy.roots.forEach((root) => root.removeFromParent());
    scene.traverse((node) => { if (node instanceof Mesh) node.geometry.dispose(); });
  });
});
