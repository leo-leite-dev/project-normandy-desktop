import {
  Box3, Group, InstancedMesh, Matrix4, Mesh, Quaternion, SkinnedMesh, Vector3,
} from 'three';
import type { Object3D } from 'three';
import type { Studio3DComponentDefinition, Studio3DComponentType, Studio3DGeometryNodeBinding } from '../types';
import { validateStudio3DComponentBindings, validateStudio3DComponentDefinitions } from './studio3d-asset-contracts';

export interface Studio3DGeometryNodeInventory {
  bindings: Studio3DGeometryNodeBinding[];
  objectsById: Map<string, Object3D>;
  modelMatricesById: Map<string, Matrix4>;
}

export interface Studio3DComponentObjectGroups {
  transform: Group;
  pivot: Group;
  motion: Group;
  content: Group;
  children: Group;
}

export interface Studio3DComponentHierarchy {
  groupsById: Map<string, Studio3DComponentObjectGroups>;
  roots: Group[];
}

export interface Studio3DOriginalNodeState {
  parent: Object3D;
  siblingIndex: number;
  matrixAutoUpdate: boolean;
  matrix: Matrix4;
  position: Vector3;
  quaternion: Quaternion;
  scale: Vector3;
}

export function inspectStudio3DGeometryNodes(scene: Object3D, assetId: string | null = null): Studio3DGeometryNodeInventory {
  scene.updateMatrixWorld(true);
  const bindings: Studio3DGeometryNodeBinding[] = [];
  const objectsById = new Map<string, Object3D>();
  const modelMatricesById = new Map<string, Matrix4>();
  const sceneWorldInverse = scene.matrixWorld.clone().invert();
  const pending: Array<{ node: Object3D; id: string; parentNodeId: string | null }> = [{ node: scene, id: 'node:root', parentNodeId: null }];
  while (pending.length > 0) {
    const entry = pending.pop();
    if (!entry) continue;
    if (bindings.length >= 100_000) throw new Error('O GLB excede o limite de 100.000 nós editáveis/inspecionáveis.');
    const { node, id, parentNodeId } = entry;
    const mesh = node instanceof Mesh;
    const position = mesh ? node.geometry.getAttribute('position') : null;
    const hasPositions = position !== null;
    const isMesh = mesh && hasPositions && !(node instanceof InstancedMesh) && !(node instanceof SkinnedMesh);
    node.updateWorldMatrix(true, false);
    const modelMatrix = sceneWorldInverse.clone().multiply(node.matrixWorld);
    modelMatricesById.set(id, modelMatrix);
    let center: [number, number, number] | null = null;
    let modelBounds: { min: [number, number, number]; max: [number, number, number] } | null = null;
    if (isMesh && position) {
      const bounds = new Box3().setFromBufferAttribute(position).applyMatrix4(modelMatrix);
      if (!bounds.isEmpty()) {
        const point = bounds.getCenter(new Vector3());
        center = [point.x, point.y, point.z];
        modelBounds = {
          min: [bounds.min.x, bounds.min.y, bounds.min.z],
          max: [bounds.max.x, bounds.max.y, bounds.max.z],
        };
      }
    }
    const reason = node instanceof SkinnedMesh
      ? 'Malha esquelética não editável no P0; vínculo poderia alterar o rig existente.'
      : node instanceof InstancedMesh
        ? 'Instâncias compartilhadas não podem ser separadas em peças independentes neste P0.'
        : mesh && !hasPositions ? 'A malha não contém atributo POSITION.' : undefined;
    bindings.push({ id, assetId, name: (node.name || node.type || 'Nó sem nome').slice(0, 120), parentNodeId, assignable: isMesh && center !== null, center, bounds: modelBounds, ...(reason ? { reason } : {}) });
    objectsById.set(id, node);
    for (let index = node.children.length - 1; index >= 0; index -= 1) {
      const child = node.children[index];
      if (child) pending.push({ node: child, id: `${id}/${index}`, parentNodeId: id });
    }
  }
  return { bindings, objectsById, modelMatricesById };
}

function neutralGlobalOrigins(components: readonly Studio3DComponentDefinition[]): Map<string, Vector3> {
  return new Map(components.map((component) => [component.id, new Vector3(...component.geometryOrigin)]));
}

export function createStudio3DComponentDefinition(input: {
  id: string;
  name: string;
  componentType: Studio3DComponentType;
  geometryNodeId: string;
  parentComponentId: string | null;
  nodeCenter: readonly [number, number, number];
  currentComponents: readonly Studio3DComponentDefinition[];
}): Studio3DComponentDefinition {
  const parentOrigin = input.parentComponentId
    ? neutralGlobalOrigins(input.currentComponents).get(input.parentComponentId)
    : new Vector3();
  if (input.parentComponentId && !parentOrigin) throw new Error('O componente-pai selecionado não existe.');
  const geometryOrigin = new Vector3(...input.nodeCenter);
  const origin: [number, number, number] = [geometryOrigin.x, geometryOrigin.y, geometryOrigin.z];
  const parentLocalPosition = geometryOrigin.clone().sub(parentOrigin ?? new Vector3());
  return {
    id: input.id,
    name: input.name.trim(),
    componentType: input.componentType,
    parentComponentId: input.parentComponentId,
    geometryNodeIds: [input.geometryNodeId],
    materialIds: [],
    coordinateSpace: 'parent_local',
    geometryOrigin: origin,
    geometryOriginSpace: 'model_local',
    position: [parentLocalPosition.x, parentLocalPosition.y, parentLocalPosition.z],
    orientationQuaternion: [0, 0, 0, 1],
    scale: [1, 1, 1],
    pivotSpace: 'component_local',
    pivot: [0, 0, 0],
    motionType: 'fixed',
    movementAxisSpace: 'component_local',
    movementAxis: null,
  };
}

export function reparentStudio3DComponent(
  components: readonly Studio3DComponentDefinition[],
  componentId: string,
  parentComponentId: string | null,
): Studio3DComponentDefinition[] {
  if (!validateStudio3DComponentDefinitions(components)) throw new Error('A estrutura atual de componentes é inválida.');
  const target = components.find((component) => component.id === componentId);
  if (!target || parentComponentId === componentId) throw new Error('A relação pai/filho selecionada é inválida.');
  const neutralOrigins = neutralGlobalOrigins(components);
  if (parentComponentId && !neutralOrigins.has(parentComponentId)) throw new Error('O componente-pai selecionado não existe.');
  let ancestor = parentComponentId;
  while (ancestor) {
    if (ancestor === componentId) throw new Error('Um componente não pode ser filho de si mesmo ou de um descendente.');
    ancestor = components.find((component) => component.id === ancestor)?.parentComponentId ?? null;
  }
  const oldParentOrigin = target.parentComponentId ? neutralOrigins.get(target.parentComponentId) : undefined;
  const newParentOrigin = parentComponentId ? neutralOrigins.get(parentComponentId) : undefined;
  const oldDefaultPosition = new Vector3(...target.geometryOrigin).sub(oldParentOrigin ?? new Vector3());
  const deltaFromDefault = new Vector3(...target.position).sub(oldDefaultPosition);
  const nextPosition = new Vector3(...target.geometryOrigin).sub(newParentOrigin ?? new Vector3()).add(deltaFromDefault);
  const updated = components.map((component) => component.id !== componentId ? component : {
    ...component,
    parentComponentId,
    position: [nextPosition.x, nextPosition.y, nextPosition.z],
  });
  if (!validateStudio3DComponentDefinitions(updated)) throw new Error('A nova hierarquia produziria uma estrutura inválida.');
  return updated;
}

export function studio3DComponentLocalMatrix(component: Studio3DComponentDefinition): Matrix4 {
  const pivot = new Vector3(...component.pivot);
  const position = new Vector3(...component.position);
  const quaternion = new Quaternion(...component.orientationQuaternion).normalize();
  const scale = new Vector3(...component.scale);
  return new Matrix4().makeTranslation(position.x, position.y, position.z)
    .multiply(new Matrix4().makeTranslation(pivot.x, pivot.y, pivot.z))
    .multiply(new Matrix4().makeRotationFromQuaternion(quaternion))
    .multiply(new Matrix4().makeScale(scale.x, scale.y, scale.z))
    .multiply(new Matrix4().makeTranslation(-pivot.x, -pivot.y, -pivot.z));
}

export function studio3DComponentGlobalMatrices(components: readonly Studio3DComponentDefinition[]): Map<string, Matrix4> {
  if (!validateStudio3DComponentDefinitions(components)) throw new Error('Não é possível calcular transforms globais para uma hierarquia inválida.');
  const byId = new Map(components.map((component) => [component.id, component]));
  const global = new Map<string, Matrix4>();
  const resolve = (id: string): Matrix4 => {
    const cached = global.get(id);
    if (cached) return cached.clone();
    const component = byId.get(id);
    if (!component) throw new Error('A hierarquia aponta para um componente inexistente.');
    const parent = component.parentComponentId ? resolve(component.parentComponentId) : new Matrix4();
    const matrix = parent.multiply(studio3DComponentLocalMatrix(component));
    global.set(id, matrix.clone());
    return matrix;
  };
  components.forEach((component) => { resolve(component.id); });
  return global;
}

function setGroupTransform(component: Studio3DComponentDefinition, groups: Studio3DComponentObjectGroups): void {
  groups.transform.position.set(...component.position);
  groups.pivot.position.set(...component.pivot);
  groups.motion.quaternion.set(...component.orientationQuaternion).normalize();
  groups.motion.scale.set(...component.scale);
  groups.content.position.set(
    -component.pivot[0] - component.geometryOrigin[0],
    -component.pivot[1] - component.geometryOrigin[1],
    -component.pivot[2] - component.geometryOrigin[2],
  );
  groups.children.position.set(-component.pivot[0], -component.pivot[1], -component.pivot[2]);
  groups.transform.updateMatrix();
  groups.pivot.updateMatrix();
  groups.motion.updateMatrix();
  groups.content.updateMatrix();
  groups.children.updateMatrix();
}

export function buildStudio3DComponentHierarchy(
  scene: Object3D,
  inventory: Studio3DGeometryNodeInventory,
  components: readonly Studio3DComponentDefinition[],
  expectedAssetId?: string,
): Studio3DComponentHierarchy {
  if (!validateStudio3DComponentBindings(components, inventory.bindings, expectedAssetId)) {
    throw new Error('A hierarquia contém vínculos inexistentes, ambíguos ou sobrepostos no GLB.');
  }
  const groupsById = new Map<string, Studio3DComponentObjectGroups>();
  for (const component of components) {
    const transform = new Group();
    transform.name = `NormandyComponent:${component.id}`;
    transform.userData['normandyStudio3DComponentId'] = component.id;
    const pivot = new Group();
    pivot.name = `NormandyPivot:${component.id}`;
    const motion = new Group();
    motion.name = `NormandyMotion:${component.id}`;
    const content = new Group();
    content.name = `NormandyContent:${component.id}`;
    const children = new Group();
    children.name = `NormandyChildren:${component.id}`;
    transform.add(pivot);
    pivot.add(motion);
    motion.add(content, children);
    groupsById.set(component.id, { transform, pivot, motion, content, children });
  }
  const roots: Group[] = [];
  for (const component of components) {
    const groups = groupsById.get(component.id);
    if (!groups) throw new Error('Não foi possível preparar o nó de transformação do componente.');
    if (!component.parentComponentId) {
      scene.add(groups.transform);
      roots.push(groups.transform);
    } else {
      const parentGroups = groupsById.get(component.parentComponentId);
      if (!parentGroups) throw new Error('O componente-pai não possui um grupo de transformação.');
      parentGroups.children.add(groups.transform);
    }
  }
  scene.updateMatrixWorld(true);
  for (const component of components) {
    const content = groupsById.get(component.id)?.content;
    if (!content) continue;
    for (const nodeId of component.geometryNodeIds) {
      const object = inventory.objectsById.get(nodeId);
      if (!object) throw new Error(`O nó GLB ${nodeId} não foi encontrado durante a montagem.`);
      const localMatrix = inventory.modelMatricesById.get(nodeId);
      if (!localMatrix) throw new Error(`A matriz fonte do nó GLB ${nodeId} não foi inspecionada.`);
      content.add(object);
      object.matrixAutoUpdate = false;
      object.matrix.copy(localMatrix);
      object.matrixWorldNeedsUpdate = true;
    }
  }
  for (const component of components) {
    const groups = groupsById.get(component.id);
    if (groups) setGroupTransform(component, groups);
  }
  scene.updateMatrixWorld(true);
  return { groupsById, roots };
}

export function updateStudio3DComponentHierarchy(
  hierarchy: Studio3DComponentHierarchy,
  components: readonly Studio3DComponentDefinition[],
): void {
  if (!validateStudio3DComponentDefinitions(components)) throw new Error('A estrutura de componentes recebida é inválida.');
  if (hierarchy.groupsById.size !== components.length || components.some((component) => !hierarchy.groupsById.has(component.id))) {
    throw new Error('A hierarquia mudou; ela precisa ser remontada a partir dos vínculos GLB.');
  }
  for (const component of components) {
    const groups = hierarchy.groupsById.get(component.id);
    if (!groups) throw new Error('O nó de transformação do componente não existe.');
    setGroupTransform(component, groups);
  }
  hierarchy.roots[0]?.parent?.updateMatrixWorld(true);
}

export function restoreStudio3DGeometryNodes(
  inventory: Studio3DGeometryNodeInventory,
  originalStates: ReadonlyMap<string, Studio3DOriginalNodeState>,
): void {
  for (const [nodeId, state] of originalStates) {
    const node = inventory.objectsById.get(nodeId);
    if (!node) continue;
    state.parent.add(node);
    const restoredIndex = state.parent.children.indexOf(node);
    if (restoredIndex >= 0 && restoredIndex !== state.siblingIndex) {
      state.parent.children.splice(restoredIndex, 1);
      state.parent.children.splice(Math.min(state.siblingIndex, state.parent.children.length), 0, node);
    }
    node.matrixAutoUpdate = state.matrixAutoUpdate;
    node.matrix.copy(state.matrix);
    node.position.copy(state.position);
    node.quaternion.copy(state.quaternion);
    node.scale.copy(state.scale);
    node.matrixWorldNeedsUpdate = true;
  }
  inventory.objectsById.values().next().value?.updateMatrixWorld(true);
}

export function captureStudio3DGeometryNodeStates(
  inventory: Studio3DGeometryNodeInventory,
): Map<string, Studio3DOriginalNodeState> {
  const result = new Map<string, Studio3DOriginalNodeState>();
  const assignableNodeIds = new Set(inventory.bindings.filter((binding) => binding.assignable).map((binding) => binding.id));
  for (const [nodeId, node] of inventory.objectsById) {
    if (!node.parent || !assignableNodeIds.has(nodeId)) continue;
    result.set(nodeId, {
      parent: node.parent,
      siblingIndex: node.parent.children.indexOf(node),
      matrixAutoUpdate: node.matrixAutoUpdate,
      matrix: node.matrix.clone(),
      position: node.position.clone(),
      quaternion: node.quaternion.clone(),
      scale: node.scale.clone(),
    });
  }
  return result;
}
