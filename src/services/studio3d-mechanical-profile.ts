import { Box3, Matrix4, Vector3 } from 'three';
import type {
  Studio3DComponentDefinition, Studio3DGeometryNodeBinding, Studio3DMechanicalProfile,
} from '../types';
import { validateStudio3DComponentBindings, validateStudio3DMechanicalProfile } from './studio3d-asset-contracts';
import { studio3DComponentGlobalMatrices } from './studio3d-components';

export const MAX_STUDIO3D_MECHANICAL_PROFILE_BYTES = 256 * 1024;
const MAX_STUDIO3D_MECHANICAL_SWEEP_PAIRS = 500_000;
const MAX_STUDIO3D_MECHANICAL_WARNINGS_PER_WHEEL = 3;

export interface ParsedStudio3DMechanicalProfile {
  profile: Studio3DMechanicalProfile;
  sha256: string;
  filename: string;
}

export interface Studio3DMechanicalCheck {
  code: string;
  severity: 'info' | 'warning' | 'error';
  message: string;
  componentId?: string;
  mountId?: string;
}

export interface Studio3DMechanicalAnalysis {
  status: 'compatible' | 'warnings' | 'incompatible';
  checks: Studio3DMechanicalCheck[];
  actualBounds: { min: [number, number, number]; max: [number, number, number] } | null;
}

function boxFromNode(node: Studio3DGeometryNodeBinding): Box3 | null {
  if (!node.bounds) return null;
  return new Box3(new Vector3(...node.bounds.min), new Vector3(...node.bounds.max));
}

function transformNodeBounds(
  node: Studio3DGeometryNodeBinding,
  component: Studio3DComponentDefinition | undefined,
  componentMatrix: Matrix4 | undefined,
): Box3 | null {
  const bounds = boxFromNode(node);
  if (!bounds) return null;
  if (!component || !componentMatrix) return bounds;
  bounds.translate(new Vector3(-component.geometryOrigin[0], -component.geometryOrigin[1], -component.geometryOrigin[2]));
  return bounds.applyMatrix4(componentMatrix);
}

function mergeBoxes(boxes: readonly Box3[]): Box3 | null {
  if (boxes.length === 0) return null;
  return boxes.reduce((merged, bounds) => merged.union(bounds.clone()), new Box3().makeEmpty());
}

function tuple(vector: Vector3): [number, number, number] {
  return [vector.x, vector.y, vector.z];
}

function normalized(vector: readonly number[]): Vector3 {
  return new Vector3(vector[0]!, vector[1]!, vector[2]!).normalize();
}

/** Reads a small JSON mechanical profile as immutable data; the selected source file is never written. */
export async function parseStudio3DMechanicalProfileFile(file: File): Promise<ParsedStudio3DMechanicalProfile> {
  if (!file.name.toLowerCase().endsWith('.json') || file.size <= 0 || file.size > MAX_STUDIO3D_MECHANICAL_PROFILE_BYTES) {
    throw new Error('Selecione um perfil JSON não vazio de até 256 KiB. O arquivo externo é somente leitura.');
  }
  const bytes = new Uint8Array(await file.arrayBuffer());
  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new Error('O perfil mecânico não é um JSON UTF-8 válido. O arquivo original não foi alterado.');
  }
  if (!validateStudio3DMechanicalProfile(raw)) {
    throw new Error('O perfil não corresponde ao schema mecânico v1 (GLB local, metros, bounds e pontos de montagem válidos).');
  }
  if (!globalThis.crypto?.subtle) throw new Error('SHA-256 WebCrypto indisponível; o perfil não foi aceito.');
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  const sha256 = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { profile: raw, sha256, filename: file.name.slice(0, 160) };
}

function sweptAabbOverlapInterval(
  moving: Box3,
  obstacle: Box3,
  direction: Vector3,
  travelStart: number,
  travelEnd: number,
  clearance: number,
): [number, number] | null {
  let enter = travelStart;
  let exit = travelEnd;
  const movingMin = [moving.min.x, moving.min.y, moving.min.z];
  const movingMax = [moving.max.x, moving.max.y, moving.max.z];
  const obstacleMin = [obstacle.min.x, obstacle.min.y, obstacle.min.z];
  const obstacleMax = [obstacle.max.x, obstacle.max.y, obstacle.max.z];
  const axis = [direction.x, direction.y, direction.z];

  for (let index = 0; index < 3; index += 1) {
    const speed = axis[index]!;
    if (Math.abs(speed) < 1e-10) {
      if (movingMax[index]! + clearance < obstacleMin[index]!
        || movingMin[index]! - clearance > obstacleMax[index]!) return null;
      continue;
    }
    const first = (obstacleMin[index]! - clearance - movingMax[index]!) / speed;
    const second = (obstacleMax[index]! + clearance - movingMin[index]!) / speed;
    enter = Math.max(enter, Math.min(first, second));
    exit = Math.min(exit, Math.max(first, second));
    if (enter > exit) return null;
  }
  return [enter, exit];
}

function formatMeters(value: number): string {
  return `${value.toFixed(3)} m`;
}

/**
 * Compares a GLB scene with the externally supplied mechanical envelope.
 * Suspension clearance is a continuous swept-AABB test: conservative (may warn on
 * empty space inside mesh bounds), but it cannot skip a collision between samples.
 */
export function analyzeStudio3DMechanicalFit(
  profile: Studio3DMechanicalProfile,
  components: readonly Studio3DComponentDefinition[],
  sceneNodes: readonly Studio3DGeometryNodeBinding[],
  wheelMountAssignments: Readonly<Record<string, string>>,
  expectedAssetId: string,
): Studio3DMechanicalAnalysis {
  const checks: Studio3DMechanicalCheck[] = [];
  const add = (code: string, severity: Studio3DMechanicalCheck['severity'], message: string, componentId?: string, mountId?: string) => {
    checks.push({ code, severity, message, ...(componentId ? { componentId } : {}), ...(mountId ? { mountId } : {}) });
  };
  if (!validateStudio3DMechanicalProfile(profile)) {
    return { status: 'incompatible', actualBounds: null, checks: [{ code: 'invalid-profile', severity: 'error', message: 'O perfil mecânico não passou na validação.' }] };
  }
  if (!/^[a-f0-9]{64}$/i.test(expectedAssetId) || !validateStudio3DComponentBindings(components, sceneNodes, expectedAssetId)) {
    return { status: 'incompatible', actualBounds: null, checks: [{ code: 'invalid-glb-bindings', severity: 'error', message: 'As definições não correspondem aos nós geométricos deste Asset GLB.' }] };
  }

  const wheelComponents = components.filter((component) => component.componentType === 'wheel');
  const mountsById = new Map(profile.wheelMounts.map((mount) => [mount.id, mount]));
  const assignedMountIds = Object.values(wheelMountAssignments);
  const assignmentsValid = wheelComponents.length === profile.wheelMounts.length
    && wheelComponents.length === Object.keys(wheelMountAssignments).length
    && wheelComponents.every((component) => mountsById.has(wheelMountAssignments[component.id] ?? ''))
    && new Set(assignedMountIds).size === assignedMountIds.length
    && profile.wheelMounts.every((mount) => assignedMountIds.includes(mount.id));
  if (!assignmentsValid) {
    add('wheel-mount-assignment', 'error', 'Associe cada roda a um ponto mecânico distinto; o número de rodas e pontos de montagem deve coincidir.');
  }

  let globalMatrices: Map<string, Matrix4>;
  try {
    globalMatrices = studio3DComponentGlobalMatrices(components);
  } catch {
    return { status: 'incompatible', actualBounds: null, checks: [...checks, { code: 'invalid-hierarchy', severity: 'error', message: 'A hierarquia de componentes não permite calcular transforms globais.' }] };
  }

  const componentByNodeId = new Map<string, Studio3DComponentDefinition>();
  const nodesById = new Map(sceneNodes.map((node) => [node.id, node]));
  for (const component of components) {
    for (const nodeId of component.geometryNodeIds) componentByNodeId.set(nodeId, component);
  }
  const worldBoundsByNodeId = new Map<string, Box3>();
  const missingBounds = sceneNodes.filter((node) => node.assignable && !node.bounds);
  if (missingBounds.length > 0) {
    add('geometry-bounds-unavailable', 'error', `${missingBounds.length} nó(s) GLB não têm bounds geométricos verificáveis.`);
  }
  for (const node of sceneNodes) {
    if (!node.assignable || !node.bounds) continue;
    const component = componentByNodeId.get(node.id);
    const transformed = transformNodeBounds(node, component, component ? globalMatrices.get(component.id) : undefined);
    if (transformed) worldBoundsByNodeId.set(node.id, transformed);
  }
  const actualBoundsBox = mergeBoxes([...worldBoundsByNodeId.values()]);
  const actualBounds = actualBoundsBox?.isEmpty() ? null : actualBoundsBox
    ? { min: tuple(actualBoundsBox.min), max: tuple(actualBoundsBox.max) } : null;
  if (!actualBounds) {
    add('geometry-empty', 'error', 'O GLB não contém bounds de geometria que possam ser medidos.');
  } else {
    const actualMin = actualBounds.min;
    const actualMax = actualBounds.max;
    const expectedMin = profile.vehicleBounds.min;
    const expectedMax = profile.vehicleBounds.max;
    const tolerance = profile.vehicleBounds.tolerance;
    const actualSize = actualMax.map((value, axis) => value - actualMin[axis]!);
    const expectedSize = expectedMax.map((value, axis) => value - expectedMin[axis]!);
    const actualCenter = actualMax.map((value, axis) => (value + actualMin[axis]!) / 2);
    const expectedCenter = expectedMax.map((value, axis) => (value + expectedMin[axis]!) / 2);
    const axes = ['X', 'Y', 'Z'];
    for (let axis = 0; axis < 3; axis += 1) {
      const centerDelta = actualCenter[axis]! - expectedCenter[axis]!;
      if (Math.abs(centerDelta) > tolerance[axis]!) {
        add('vehicle-position', 'error', `Centro do veículo deslocado no eixo ${axes[axis]} em ${formatMeters(centerDelta)}; tolerância ${formatMeters(tolerance[axis]!)}.`);
      }
      const sizeDelta = actualSize[axis]! - expectedSize[axis]!;
      if (Math.abs(sizeDelta) > tolerance[axis]! * 2) {
        add('vehicle-scale', 'error', `Dimensão do veículo no eixo ${axes[axis]} difere em ${formatMeters(sizeDelta)}; verifique escala e bounds.`);
      }
    }
    if (!checks.some((check) => check.code === 'vehicle-position' || check.code === 'vehicle-scale')) {
      add('vehicle-bounds-match', 'info', 'Escala, centro e bounds globais estão dentro das tolerâncias do perfil externo.');
    }
  }

  const sweepBudgetExceeded = wheelComponents.length * worldBoundsByNodeId.size > MAX_STUDIO3D_MECHANICAL_SWEEP_PAIRS;
  if (sweepBudgetExceeded) {
    add('suspension-analysis-limit', 'error', 'A análise do curso excede 500.000 pares de bounds; reduza a complexidade/segmentação antes de aprovar a preparação.');
  }

  if (assignmentsValid) {
    for (const component of wheelComponents) {
      const mountId = wheelMountAssignments[component.id]!;
      const mount = mountsById.get(mountId)!;
      const matrix = globalMatrices.get(component.id);
      const movingBounds = mergeBoxes(component.geometryNodeIds
        .map((nodeId) => worldBoundsByNodeId.get(nodeId)).filter((bounds): bounds is Box3 => bounds !== undefined));
      const center = movingBounds?.getCenter(new Vector3()) ?? null;
      const pivot = matrix ? new Vector3(...component.pivot).applyMatrix4(matrix) : null;
      if (!center || !pivot) {
        add('wheel-transform-unavailable', 'error', 'Não foi possível calcular o centro/pivô global da roda.', component.id, mountId);
        continue;
      }
      const expectedCenter = new Vector3(...mount.wheelCenter);
      const centerError = center.distanceTo(expectedCenter);
      const pivotError = pivot.distanceTo(expectedCenter);
      if (centerError > mount.centerTolerance) {
        add('wheel-center-offset', 'error', `Centro da roda difere do ponto de montagem em ${formatMeters(centerError)}; tolerância ${formatMeters(mount.centerTolerance)}.`, component.id, mountId);
      } else {
        add('wheel-center-match', 'info', `Centro da roda coincide com o ponto ${mount.name} dentro da tolerância.`, component.id, mountId);
      }
      if (pivotError > mount.pivotTolerance) {
        add('wheel-pivot-offset', 'error', `Pivô da roda difere do ponto de montagem em ${formatMeters(pivotError)}; tolerância ${formatMeters(mount.pivotTolerance)}.`, component.id, mountId);
      } else {
        add('wheel-pivot-match', 'info', `Pivô da roda coincide com o ponto ${mount.name} dentro da tolerância.`, component.id, mountId);
      }

      if (component.motionType !== 'rotation' || !component.movementAxis || !matrix) {
        add('wheel-axle-axis-missing', 'error', 'A roda precisa de eixo de movimento rotacional verificável.', component.id, mountId);
      } else {
        const actualAxis = normalized(component.movementAxis).transformDirection(matrix);
        const expectedAxis = normalized(mount.axleAxis);
        const axisDot = Math.min(1, Math.abs(actualAxis.dot(expectedAxis)));
        const axisError = Math.acos(axisDot) * 180 / Math.PI;
        if (axisError > mount.axisToleranceDegrees) {
          add('wheel-axle-axis-offset', 'error', `Eixo da roda difere do eixo mecânico em ${axisError.toFixed(2)}°; tolerância ${mount.axisToleranceDegrees.toFixed(2)}°.`, component.id, mountId);
        } else {
          add('wheel-axle-axis-match', 'info', `Eixo da roda alinhado ao perfil com erro ${axisError.toFixed(2)}°.`, component.id, mountId);
        }
      }

      if (!movingBounds) {
        add('wheel-bounds-unavailable', 'error', 'A geometria da roda não tem bounds para o ensaio de curso.', component.id, mountId);
        continue;
      }
      if (sweepBudgetExceeded) continue;
      const suspensionAxis = normalized(mount.suspensionAxis);
      const travelStart = -mount.compressionTravel;
      const travelEnd = mount.extensionTravel;
      let collisionCount = 0;
      const collisionExamples: Array<{ name: string; interval: [number, number] }> = [];
      for (const [obstacleNodeId, obstacleBounds] of worldBoundsByNodeId) {
        if (component.geometryNodeIds.includes(obstacleNodeId)) continue;
        const interval = sweptAabbOverlapInterval(
          movingBounds, obstacleBounds, suspensionAxis, travelStart, travelEnd, profile.requiredClearance,
        );
        if (!interval) continue;
        collisionCount += 1;
        if (collisionExamples.length < MAX_STUDIO3D_MECHANICAL_WARNINGS_PER_WHEEL) {
          collisionExamples.push({ name: nodesById.get(obstacleNodeId)?.name ?? obstacleNodeId, interval });
        }
      }
      if (collisionCount === 0) {
        add('suspension-swept-clear', 'info',
          `Nenhuma sobreposição AABB foi encontrada no curso contínuo [${formatMeters(travelStart)}, ${formatMeters(travelEnd)}].`,
          component.id, mountId);
      } else {
        for (const { name, interval } of collisionExamples) {
          add('suspension-swept-aabb-overlap', 'warning',
            `Curso [${formatMeters(interval[0])}, ${formatMeters(interval[1])}] pode intersectar “${name}” segundo bounds AABB conservadores; revisar a malha.`,
            component.id, mountId);
        }
        if (collisionCount > collisionExamples.length) {
          add('suspension-swept-aabb-summary', 'warning', `${collisionCount - collisionExamples.length} outra(s) possível(is) sobreposição(ões) AABB neste curso.`, component.id, mountId);
        }
      }
    }
  }

  const status = checks.some((check) => check.severity === 'error')
    ? 'incompatible' : checks.some((check) => check.severity === 'warning') ? 'warnings' : 'compatible';
  return { status, checks, actualBounds };
}
