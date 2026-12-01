import { Box3, BoxGeometry, Group, Mesh, MeshBasicMaterial, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { createStudio3DComponentDefinition, inspectStudio3DGeometryNodes } from './studio3d-components';
import { validateStudio3DMechanicalProfile } from './studio3d-asset-contracts';
import { analyzeStudio3DMechanicalFit, parseStudio3DMechanicalProfileFile } from './studio3d-mechanical-profile';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding, Studio3DMechanicalProfile } from '../types';

const assetId = 'a'.repeat(64);
const wheelSpecs = [
  ['wheel.front_left', 1.1, 0.52, 0.8],
  ['wheel.front_right', 1.1, 0.52, -0.8],
  ['wheel.rear_left', -1.1, 0.52, 0.8],
  ['wheel.rear_right', -1.1, 0.52, -0.8],
] as const;

function vehicleFixture(bodyWidth = 0.85, addMidCourseObstacle = false) {
  const scene = new Group();
  const body = new Mesh(new BoxGeometry(3.4, 0.7, bodyWidth), new MeshBasicMaterial());
  body.name = 'body.main';
  body.position.set(0, 1.05, 0);
  scene.add(body);
  for (const [name, x, y, z] of wheelSpecs) {
    const wheel = new Mesh(new BoxGeometry(0.76, 0.76, 0.32), new MeshBasicMaterial());
    wheel.name = name;
    wheel.position.set(x, y, z);
    scene.add(wheel);
  }
  if (addMidCourseObstacle) {
    const bumpStop = new Mesh(new BoxGeometry(0.05, 0.04, 0.05), new MeshBasicMaterial());
    bumpStop.name = 'compression.bump.stop';
    bumpStop.position.set(1.1, 0.97, 0.8);
    scene.add(bumpStop);
  }
  const inventory = inspectStudio3DGeometryNodes(scene, assetId);
  const find = (name: string): Studio3DGeometryNodeBinding & { center: [number, number, number]; bounds: { min: [number, number, number]; max: [number, number, number] } } => {
    const node = inventory.bindings.find((candidate) => candidate.name === name && candidate.assignable);
    if (!node?.center || !node.bounds) throw new Error(`Fixture sem bounds para ${name}`);
    return node as Studio3DGeometryNodeBinding & { center: [number, number, number]; bounds: { min: [number, number, number]; max: [number, number, number] } };
  };
  const bodyNode = find('body.main');
  const components: Studio3DComponentDefinition[] = [createStudio3DComponentDefinition({
    id: 'body.main', name: 'Carroceria', componentType: 'body', geometryNodeId: bodyNode.id,
    parentComponentId: null, nodeCenter: bodyNode.center, currentComponents: [],
  })];
  for (const [name] of wheelSpecs) {
    const node = find(name);
    components.push({
      ...createStudio3DComponentDefinition({
        id: name, name, componentType: 'wheel', geometryNodeId: node.id,
        parentComponentId: 'body.main', nodeCenter: node.center, currentComponents: components,
      }),
      motionType: 'rotation', movementAxis: [0, 0, 1],
    });
  }
    const bounds = inventory.bindings.filter((node) => node.assignable && node.bounds)
    .reduce((box, node) => box.union(new Box3(
      new Vector3(...node.bounds!.min),
      new Vector3(...node.bounds!.max),
    )), new Box3().makeEmpty());
  const profile: Studio3DMechanicalProfile = {
    schemaVersion: 1, profileId: 'fixture.vehicle', name: 'Veículo fixture', version: '1.0',
    coordinateSystem: { frame: 'glb_model_local', units: 'm', upAxis: 'Y', forwardAxis: 'X' },
    vehicleBounds: {
      min: [bounds.min.x, bounds.min.y, bounds.min.z], max: [bounds.max.x, bounds.max.y, bounds.max.z],
      tolerance: [0.01, 0.01, 0.01],
    },
    requiredClearance: 0.02,
    wheelMounts: wheelSpecs.map(([id, x, y, z]) => ({
      id: `mount.${id}`, name: id, wheelCenter: [x, y, z], axleAxis: [0, 0, 1], suspensionAxis: [0, -1, 0],
      compressionTravel: 0.15, extensionTravel: 0.25, centerTolerance: 0.01, pivotTolerance: 0.01, axisToleranceDegrees: 1,
    })),
  };
  const assignments = Object.fromEntries(wheelSpecs.map(([id]) => [id, `mount.${id}`]));
  return { scene, inventory, components, profile, assignments };
}

describe('perfil mecânico externo e preparação veicular P1', () => {
  it('valida e lê um perfil JSON somente leitura com hash SHA-256', async () => {
    const fixture = vehicleFixture();
    const file = new File([JSON.stringify(fixture.profile)], 'vehicle-profile.json', { type: 'application/json' });
    const parsed = await parseStudio3DMechanicalProfileFile(file);
    expect(parsed.profile).toEqual(fixture.profile);
    expect(parsed.sha256).toMatch(/^[a-f0-9]{64}$/);
    expect(parsed.filename).toBe('vehicle-profile.json');
    expect(validateStudio3DMechanicalProfile(fixture.profile)).toBe(true);
  });

  it('rejeita schema inválido, eixos não normalizados e pontos de montagem duplicados', () => {
    const fixture = vehicleFixture();
    expect(validateStudio3DMechanicalProfile({ ...fixture.profile, coordinateSystem: { ...fixture.profile.coordinateSystem, units: 'cm' } })).toBe(false);
    expect(validateStudio3DMechanicalProfile({
      ...fixture.profile,
      wheelMounts: fixture.profile.wheelMounts.map((mount, index) => index === 0 ? { ...mount, axleAxis: [0, 0, 2] } : mount),
    })).toBe(false);
    expect(validateStudio3DMechanicalProfile({
      ...fixture.profile,
      wheelMounts: fixture.profile.wheelMounts.map((mount, index) => index === 0 ? { ...mount, id: fixture.profile.wheelMounts[1]!.id } : mount),
    })).toBe(false);
  });

  it('confere centro, pivô, eixo, escala e bounds; o curso completo não produz sobreposição AABB no fixture', () => {
    const fixture = vehicleFixture();
    const analysis = analyzeStudio3DMechanicalFit(fixture.profile, fixture.components, fixture.inventory.bindings, fixture.assignments, assetId);
    expect(analysis.status).toBe('compatible');
    expect(analysis.actualBounds).toEqual(fixture.profile.vehicleBounds && {
      min: fixture.profile.vehicleBounds.min, max: fixture.profile.vehicleBounds.max,
    });
    expect(analysis.checks.filter(({ code }) => code === 'suspension-swept-clear')).toHaveLength(4);
    expect(analysis.checks.some(({ severity }) => severity === 'error' || severity === 'warning')).toBe(false);
  });

  it('alerta desvio de pivot/eixo, posição/escala e colisão potencial em qualquer ponto do curso', () => {
    const fixture = vehicleFixture(1.8);
    const changed = fixture.components.map((component) => component.id === 'wheel.front_left' ? {
      ...component,
      position: [component.position[0] + 0.2, component.position[1], component.position[2]] as [number, number, number],
      pivot: [0.08, 0, 0] as [number, number, number],
      movementAxis: [0, 1, 0] as [number, number, number],
    } : component.id === 'body.main' ? { ...component, scale: [1.2, 1, 1] as [number, number, number] } : component);
    const analysis = analyzeStudio3DMechanicalFit(fixture.profile, changed, fixture.inventory.bindings, fixture.assignments, assetId);
    expect(analysis.status).toBe('incompatible');
    expect(analysis.checks.some(({ code }) => code === 'wheel-center-offset')).toBe(true);
    expect(analysis.checks.some(({ code }) => code === 'wheel-pivot-offset')).toBe(true);
    expect(analysis.checks.some(({ code }) => code === 'wheel-axle-axis-offset')).toBe(true);
    expect(analysis.checks.some(({ code }) => code === 'vehicle-scale')).toBe(true);
    expect(analysis.checks.some(({ code }) => code === 'suspension-swept-aabb-overlap')).toBe(true);
  });

  it('encontra interferência que só ocorre no meio do curso, sem depender de amostras discretas', () => {
    const fixture = vehicleFixture(0.85, true);
    const analysis = analyzeStudio3DMechanicalFit(fixture.profile, fixture.components, fixture.inventory.bindings, fixture.assignments, assetId);
    const midCourse = analysis.checks.find((check) => check.code === 'suspension-swept-aabb-overlap'
      && check.componentId === 'wheel.front_left' && check.message.includes('compression.bump.stop'));
    expect(midCourse?.severity).toBe('warning');
    expect(midCourse?.message).toContain('[-0.150 m, -0.030 m]');
  });

  it('alerta origem geométrica filha incoerente com o frame local do GLB', () => {
    const fixture = vehicleFixture();
    const legacyChildOrigin = fixture.components.map((component) => component.id === 'wheel.front_left'
      ? { ...component, geometryOrigin: [1.1, -0.53, 0.8] as [number, number, number] }
      : component);
    const analysis = analyzeStudio3DMechanicalFit(fixture.profile, legacyChildOrigin, fixture.inventory.bindings, fixture.assignments, assetId);
    expect(analysis.status).toBe('incompatible');
    expect(analysis.checks.some(({ code, componentId }) => code === 'wheel-center-offset' && componentId === 'wheel.front_left')).toBe(true);
  });

  it('exige associação bijetiva e bounds inspecionáveis para executar o ensaio mecânico', () => {
    const fixture = vehicleFixture();
    const duplicateMount = { ...fixture.assignments, 'wheel.front_right': 'mount.wheel.front_left' };
    const duplicated = analyzeStudio3DMechanicalFit(fixture.profile, fixture.components, fixture.inventory.bindings, duplicateMount, assetId);
    expect(duplicated.status).toBe('incompatible');
    expect(duplicated.checks.some(({ code }) => code === 'wheel-mount-assignment')).toBe(true);

    const nodesWithoutBounds = fixture.inventory.bindings.map((node) => {
      if (node.id !== 'node:root/1') return node;
      const withoutBounds = { ...node };
      delete withoutBounds.bounds;
      return withoutBounds;
    });
    const missing = analyzeStudio3DMechanicalFit(fixture.profile, fixture.components, nodesWithoutBounds, fixture.assignments, assetId);
    expect(missing.status).toBe('incompatible');
    expect(missing.checks.some(({ code }) => code === 'geometry-bounds-unavailable')).toBe(true);
  });
});
