import { Vector3, type Mesh } from 'three';
import { PAINT_FACE_PROTECTION_FLAG, PAINT_FACE_STATE, type Studio3DPaintPlanFaceBinding } from './studio3d-paint-plan-binding';

export const MULTIVIEW_ENGINE_STATE = {
  none: 0,
  confirmed: 1,
  recovered: 2,
  conflict: 3,
  insufficient: 4,
  notTargeted: 5,
} as const;

export interface Studio3DTopologyFaceEvidence {
  sourceAssetSha256: string;
  meshFaceCounts: number[];
  engineSupportByMesh: Float32Array[];
  visiblePixelsByMesh: Uint32Array[];
  ambiguousByMesh: Uint8Array[];
  multiviewStateByMesh: Uint8Array[];
  multiviewStrongViewsByMesh: Uint8Array[];
}

export interface Studio3DTopologyProposalRegion {
  regionId: string;
  meshIndex: number;
  firstFaceId: number;
  seedFaceCount: number;
  recoveredFaceCount: number;
  topologyAddedFaceCount: number;
  uncertainBoundaryFaceCount: number;
}

export interface Studio3DTopologyProposal {
  sourceAssetSha256: string;
  meshFaceCounts: number[];
  baselineCandidateFaceIdsByMesh: number[][];
  multiviewRecoveredFaceIdsByMesh: number[][];
  topologyAddedFaceIdsByMesh: number[][];
  lowSupportTopologyFaceIdsByMesh: number[][];
  uncertainFaceIdsByMesh: number[][];
  regionSummaries: Studio3DTopologyProposalRegion[];
  normalBoundaryThresholdDegrees: number | null;
  engineVoteShareThreshold: number | null;
  seedInternalEdgeCount: number;
  graph: { manifoldEdges: number; boundaryEdges: number; nonManifoldEdges: number; materialBoundaries: number };
  requiresHumanConfirmation: true;
  changesBaseFaceStates: false;
}

interface FaceNeighbor {
  faceId: number;
  dihedralDegrees: number;
  materialBoundary: boolean;
  topological: boolean;
}

interface FaceGraph {
  neighbors: FaceNeighbor[][];
  nonManifoldFaceIds: Set<number>;
  boundaryFaceIds: Set<number>;
  stats: Studio3DTopologyProposal['graph'];
}

interface EdgeRecord {
  firstFace: number;
  secondFace: number;
  count: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))] ?? null;
}

export function compressFaceIdRanges(faceIds: readonly number[]): Array<{ start: number; endExclusive: number }> {
  const ordered = [...new Set(faceIds.filter((faceId) => Number.isSafeInteger(faceId) && faceId >= 0))].sort((left, right) => left - right);
  const ranges: Array<{ start: number; endExclusive: number }> = [];
  for (const faceId of ordered) {
    const previous = ranges[ranges.length - 1];
    if (previous && previous.endExclusive === faceId) previous.endExclusive += 1;
    else ranges.push({ start: faceId, endExclusive: faceId + 1 });
  }
  return ranges;
}

function faceMaterialIndices(mesh: Mesh, faceCount: number): Int32Array {
  const materialIndices = new Int32Array(faceCount);
  for (const group of mesh.geometry.groups) {
    const firstFace = Math.floor(group.start / 3);
    const lastFace = Math.min(faceCount, Math.floor((group.start + group.count) / 3));
    for (let faceId = firstFace; faceId < lastFace; faceId += 1) materialIndices[faceId] = group.materialIndex ?? 0;
  }
  return materialIndices;
}

function buildFaceGraph(mesh: Mesh): FaceGraph {
  const position = mesh.geometry.getAttribute('position');
  if (!position) throw new Error('A geometria não contém posições para construir adjacência de faces.');
  const index = mesh.geometry.index;
  if (!index) throw new Error('A malha não é indexada; a proposta topológica foi bloqueada em vez de inferir vizinhança por proximidade.');
  if (index.count % 3 !== 0) throw new Error('O índice da malha não contém triângulos completos.');
  const faceCount = Math.floor(index.count / 3);
  if (faceCount === 0 || faceCount > 2_000_000) throw new Error('A contagem de faces está vazia ou excede o limite de análise topológica.');
  const materialByFace = faceMaterialIndices(mesh, faceCount);
  const normals = new Float32Array(faceCount * 3);
  const edges = new Map<number, EdgeRecord>();
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();
  const ab = new Vector3();
  const ac = new Vector3();

  for (let faceId = 0; faceId < faceCount; faceId += 1) {
    const offset = faceId * 3;
    const ai = index.getX(offset);
    const bi = index.getX(offset + 1);
    const ci = index.getX(offset + 2);
    if (ai >= position.count || bi >= position.count || ci >= position.count) throw new Error(`Índice de vértice fora do intervalo na face ${faceId}.`);
    a.fromBufferAttribute(position, ai);
    b.fromBufferAttribute(position, bi);
    c.fromBufferAttribute(position, ci);
    ab.subVectors(b, a);
    ac.subVectors(c, a);
    const normal = ab.cross(ac);
    if (normal.lengthSq() > 1e-18) normal.normalize();
    const normalOffset = faceId * 3;
    normals[normalOffset] = normal.x;
    normals[normalOffset + 1] = normal.y;
    normals[normalOffset + 2] = normal.z;

    const vertices = [ai, bi, ci];
    for (let edgeIndex = 0; edgeIndex < 3; edgeIndex += 1) {
      const left = vertices[edgeIndex]!;
      const right = vertices[(edgeIndex + 1) % 3]!;
      const low = Math.min(left, right);
      const high = Math.max(left, right);
      const edgeKey = low * position.count + high;
      const edge = edges.get(edgeKey);
      if (!edge) edges.set(edgeKey, { firstFace: faceId, secondFace: -1, count: 1 });
      else if (edge.count === 1) { edge.secondFace = faceId; edge.count = 2; }
      else edge.count += 1;
    }
  }

  const neighbors: FaceNeighbor[][] = Array.from({ length: faceCount }, () => []);
  const nonManifoldFaceIds = new Set<number>();
  const boundaryFaceIds = new Set<number>();
  const stats: FaceGraph['stats'] = { manifoldEdges: 0, boundaryEdges: 0, nonManifoldEdges: 0, materialBoundaries: 0 };
  for (const edge of edges.values()) {
    if (edge.count === 1) { stats.boundaryEdges += 1; boundaryFaceIds.add(edge.firstFace); continue; }
    if (edge.count !== 2) {
      stats.nonManifoldEdges += 1;
      nonManifoldFaceIds.add(edge.firstFace);
      if (edge.secondFace >= 0) nonManifoldFaceIds.add(edge.secondFace);
      continue;
    }
    const leftOffset = edge.firstFace * 3;
    const rightOffset = edge.secondFace * 3;
    const dot = clamp(
      (normals[leftOffset]! * normals[rightOffset]!)
        + (normals[leftOffset + 1]! * normals[rightOffset + 1]!)
        + (normals[leftOffset + 2]! * normals[rightOffset + 2]!),
      -1,
      1,
    );
    const dihedralDegrees = Math.acos(dot) * 180 / Math.PI;
    const materialBoundary = materialByFace[edge.firstFace] !== materialByFace[edge.secondFace];
    if (materialBoundary) stats.materialBoundaries += 1;
    stats.manifoldEdges += 1;
    neighbors[edge.firstFace]!.push({ faceId: edge.secondFace, dihedralDegrees, materialBoundary, topological: true });
    neighbors[edge.secondFace]!.push({ faceId: edge.firstFace, dihedralDegrees, materialBoundary, topological: true });
  }
  return { neighbors, nonManifoldFaceIds, boundaryFaceIds, stats };
}


function hasProtectedSemanticBoundary(faceId: number, meshIndex: number, graph: FaceGraph, base: Studio3DPaintPlanFaceBinding): boolean {
  return (graph.neighbors[faceId] ?? []).some((neighbor) => base.faceStatesByMesh[meshIndex]?.[neighbor.faceId] === PAINT_FACE_STATE.protected);
}

function engineSeedFaceIds(meshIndex: number, base: Studio3DPaintPlanFaceBinding, evidence: Studio3DTopologyFaceEvidence): { baseline: number[]; multiview: number[] } {
  const baselineStates = base.faceStatesByMesh[meshIndex];
  const protectionFlags = base.protectionFlagsByMesh[meshIndex];
  const multiviewStates = evidence.multiviewStateByMesh[meshIndex];
  const multiviewViews = evidence.multiviewStrongViewsByMesh[meshIndex];
  if (!baselineStates || !protectionFlags || !multiviewStates || !multiviewViews) throw new Error(`Evidência incompleta para a malha ${meshIndex}.`);
  const baseline: number[] = [];
  const multiview: number[] = [];
  for (let faceId = 0; faceId < baselineStates.length; faceId += 1) {
    const flags = protectionFlags[faceId] ?? 0;
    if (baselineStates[faceId] === PAINT_FACE_STATE.candidate) { baseline.push(faceId); continue; }
    const state = multiviewStates[faceId];
    const supportedByTwoViews = (multiviewViews[faceId] ?? 0) >= 2
      && (state === MULTIVIEW_ENGINE_STATE.confirmed || state === MULTIVIEW_ENGINE_STATE.recovered);
    if (supportedByTwoViews && baselineStates[faceId] !== PAINT_FACE_STATE.protected
      && (flags & (PAINT_FACE_PROTECTION_FLAG.protectedCandidate | PAINT_FACE_PROTECTION_FLAG.unobserved)) === 0) multiview.push(faceId);
  }
  return { baseline, multiview };
}

function faceSupportThreshold(faceIds: readonly number[], meshIndex: number, evidence: Studio3DTopologyFaceEvidence): number | null {
  const support = evidence.engineSupportByMesh[meshIndex];
  const visible = evidence.visiblePixelsByMesh[meshIndex];
  if (!support || !visible) return null;
  const seedShares = faceIds.flatMap((faceId) => (visible[faceId] ?? 0) > 0 && (support[faceId] ?? 0) > 0 ? [support[faceId]!] : []);
  return percentile(seedShares, 0.1);
}

function summarizeProposalRegions(
  meshIndex: number,
  proposedFaceIds: readonly number[],
  baseSeedIds: ReadonlySet<number>,
  multiviewSeedIds: ReadonlySet<number>,
  uncertainFaceIds: ReadonlySet<number>,
  graph: FaceGraph,
  maxAngle: number | null,
): Studio3DTopologyProposalRegion[] {
  const candidateSet = new Set(proposedFaceIds);
  const visited = new Set<number>();
  const regions: Studio3DTopologyProposalRegion[] = [];
  const orderedIds = [...candidateSet].sort((left, right) => left - right);
  for (const start of orderedIds) {
    if (visited.has(start)) continue;
    const queue = [start];
    visited.add(start);
    const faces: number[] = [];
    while (queue.length > 0) {
      const faceId = queue.pop()!;
      faces.push(faceId);
      for (const neighbor of graph.neighbors[faceId] ?? []) {
        if (maxAngle === null || neighbor.dihedralDegrees > maxAngle || neighbor.materialBoundary || !candidateSet.has(neighbor.faceId) || visited.has(neighbor.faceId)) continue;
        visited.add(neighbor.faceId);
        queue.push(neighbor.faceId);
      }
    }
    const firstFaceId = faces.reduce((minimum, faceId) => Math.min(minimum, faceId), Number.POSITIVE_INFINITY);
    const uncertainBoundary = new Set<number>();
    for (const faceId of faces) {
      for (const neighbor of graph.neighbors[faceId] ?? []) if (uncertainFaceIds.has(neighbor.faceId)) uncertainBoundary.add(neighbor.faceId);
    }
    regions.push({
      regionId: `mesh-${meshIndex}-patch-${firstFaceId}`,
      meshIndex,
      firstFaceId,
      seedFaceCount: faces.filter((faceId) => baseSeedIds.has(faceId)).length,
      recoveredFaceCount: faces.filter((faceId) => multiviewSeedIds.has(faceId)).length,
      topologyAddedFaceCount: faces.filter((faceId) => !baseSeedIds.has(faceId) && !multiviewSeedIds.has(faceId)).length,
      uncertainBoundaryFaceCount: uncertainBoundary.size,
    });
  }
  return regions;
}

export function proposeConnectedEngineFaces(
  meshes: readonly Mesh[],
  base: Studio3DPaintPlanFaceBinding,
  evidence: Studio3DTopologyFaceEvidence,
): Studio3DTopologyProposal {
  if (base.target.sha256.toLowerCase() !== evidence.sourceAssetSha256.toLowerCase()) throw new Error('A evidência topológica não corresponde ao SHA-256 da base de faces.');
  if (meshes.length !== base.target.meshFaceCounts.length || meshes.length !== evidence.meshFaceCounts.length) throw new Error('A quantidade de malhas diverge entre GLB, vínculo e evidência de detecção.');

  const baselineCandidateFaceIdsByMesh: number[][] = [];
  const multiviewRecoveredFaceIdsByMesh: number[][] = [];
  const topologyAddedFaceIdsByMesh: number[][] = [];
  const lowSupportTopologyFaceIdsByMesh: number[][] = [];
  const uncertainFaceIdsByMesh: number[][] = [];
  const regionSummaries: Studio3DTopologyProposalRegion[] = [];
  const aggregateGraph = { manifoldEdges: 0, boundaryEdges: 0, nonManifoldEdges: 0, materialBoundaries: 0 };
  const thresholds: number[] = [];
  const supportThresholds: number[] = [];
  const seedInternalEdgeCounts: number[] = [];

  meshes.forEach((mesh, meshIndex) => {
    const position = mesh.geometry.getAttribute('position');
    const triangleCount = Math.floor((mesh.geometry.index?.count ?? position?.count ?? 0) / 3);
    if (!mesh.geometry.index || triangleCount !== base.target.meshFaceCounts[meshIndex]
      || triangleCount !== evidence.meshFaceCounts[meshIndex]) {
      throw new Error(`A malha ${meshIndex} não tem índice/contagem de faces compatível com o detector; a expansão topológica foi bloqueada.`);
    }
    const graph = buildFaceGraph(mesh);
    aggregateGraph.manifoldEdges += graph.stats.manifoldEdges;
    aggregateGraph.boundaryEdges += graph.stats.boundaryEdges;
    aggregateGraph.nonManifoldEdges += graph.stats.nonManifoldEdges;
    aggregateGraph.materialBoundaries += graph.stats.materialBoundaries;

    const seeds = engineSeedFaceIds(meshIndex, base, evidence);
    const baselineSet = new Set(seeds.baseline);
    const multiviewSet = new Set(seeds.multiview.filter((faceId) => !baselineSet.has(faceId)));
    const seedSet = new Set([...baselineSet, ...multiviewSet]);
    const internalSeedAngles: number[] = [];
    for (const faceId of seedSet) {
      for (const neighbor of graph.neighbors[faceId] ?? []) {
        if (neighbor.faceId > faceId && seedSet.has(neighbor.faceId) && !neighbor.materialBoundary) internalSeedAngles.push(neighbor.dihedralDegrees);
      }
    }
    seedInternalEdgeCounts.push(internalSeedAngles.length);
    const p90SeedAngle = percentile(internalSeedAngles, 0.9);
    const normalBoundaryThresholdDegrees = p90SeedAngle === null ? null : clamp(p90SeedAngle + 5, 15, 55);
    if (normalBoundaryThresholdDegrees !== null) thresholds.push(normalBoundaryThresholdDegrees);
    const engineVoteShareThreshold = faceSupportThreshold(seeds.baseline, meshIndex, evidence);
    if (engineVoteShareThreshold !== null) supportThresholds.push(engineVoteShareThreshold);
    const rawSupport = evidence.engineSupportByMesh[meshIndex];
    const visiblePixels = evidence.visiblePixelsByMesh[meshIndex];
    const ambiguous = evidence.ambiguousByMesh[meshIndex];
    const protectionFlags = base.protectionFlagsByMesh[meshIndex];
    if (!rawSupport || !visiblePixels || !ambiguous || !protectionFlags) throw new Error(`A evidência por face está incompleta na malha ${meshIndex}.`);

    const expanded = new Set<number>();
    const lowSupportExpanded = new Set<number>();
    const uncertain = new Set<number>();
    const queue = [...seedSet];
    const visited = new Set(queue);
    let queueCursor = 0;
    while (queueCursor < queue.length) {
      const currentFaceId = queue[queueCursor++]!;
      for (const neighbor of graph.neighbors[currentFaceId] ?? []) {
        const nextFaceId = neighbor.faceId;
        if (visited.has(nextFaceId)) continue;
        visited.add(nextFaceId);
        const baseState = base.faceStatesByMesh[meshIndex]?.[nextFaceId];
        if (baseState !== PAINT_FACE_STATE.unknown) continue;

        const flags = protectionFlags[nextFaceId] ?? 0;
        const hasHardProtectionBoundary = (flags & (PAINT_FACE_PROTECTION_FLAG.protectedCandidate | PAINT_FACE_PROTECTION_FLAG.originalAmbiguous | PAINT_FACE_PROTECTION_FLAG.classBoundary)) !== 0;
        const touchesKnownNonTarget = hasProtectedSemanticBoundary(nextFaceId, meshIndex, graph, base);
        const crossesSurfaceBoundary = normalBoundaryThresholdDegrees === null
          || neighbor.dihedralDegrees > normalBoundaryThresholdDegrees
          || neighbor.materialBoundary
          || graph.nonManifoldFaceIds.has(nextFaceId);
        const hasRawAmbiguity = (ambiguous[nextFaceId] ?? 0) !== 0;
        const share = rawSupport[nextFaceId] ?? 0;
        const hasDetectorSupport = (visiblePixels[nextFaceId] ?? 0) > 0
          && !hasRawAmbiguity
          && share > 0;
        if (hasHardProtectionBoundary || touchesKnownNonTarget || crossesSurfaceBoundary || hasRawAmbiguity) {
          uncertain.add(nextFaceId);
          continue;
        }
        if (hasDetectorSupport) {
          expanded.add(nextFaceId);
          if (engineVoteShareThreshold === null || share < engineVoteShareThreshold) {
            lowSupportExpanded.add(nextFaceId);
            uncertain.add(nextFaceId);
          }
        } else {
          uncertain.add(nextFaceId);
        }
        if ((flags & PAINT_FACE_PROTECTION_FLAG.unobserved) !== 0 || !hasDetectorSupport) uncertain.add(nextFaceId);
        queue.push(nextFaceId);
      }
    }

    const proposedFaces = [...seedSet, ...expanded].sort((left, right) => left - right);
    const baselineSorted = [...baselineSet].sort((left, right) => left - right);
    const recoveredSorted = [...multiviewSet].sort((left, right) => left - right);
    const expandedSorted = [...expanded].sort((left, right) => left - right);
    const lowSupportSorted = [...lowSupportExpanded].sort((left, right) => left - right);
    const uncertainSorted = [...uncertain].sort((left, right) => left - right);
    baselineCandidateFaceIdsByMesh.push(baselineSorted);
    multiviewRecoveredFaceIdsByMesh.push(recoveredSorted);
    topologyAddedFaceIdsByMesh.push(expandedSorted);
    lowSupportTopologyFaceIdsByMesh.push(lowSupportSorted);
    uncertainFaceIdsByMesh.push(uncertainSorted);
    regionSummaries.push(...summarizeProposalRegions(meshIndex, proposedFaces, baselineSet, multiviewSet, uncertain, graph, normalBoundaryThresholdDegrees));
  });

  return {
    sourceAssetSha256: base.target.sha256,
    meshFaceCounts: [...base.target.meshFaceCounts],
    baselineCandidateFaceIdsByMesh,
    multiviewRecoveredFaceIdsByMesh,
    topologyAddedFaceIdsByMesh,
    lowSupportTopologyFaceIdsByMesh,
    uncertainFaceIdsByMesh,
    regionSummaries: regionSummaries.sort((left, right) => left.meshIndex - right.meshIndex || left.firstFaceId - right.firstFaceId),
    normalBoundaryThresholdDegrees: percentile(thresholds, 0.5),
    engineVoteShareThreshold: percentile(supportThresholds, 0.5),
    seedInternalEdgeCount: seedInternalEdgeCounts.reduce((sum, count) => sum + count, 0),
    graph: aggregateGraph,
    requiresHumanConfirmation: true,
    changesBaseFaceStates: false,
  };
}
