import { Box3, Vector3, type Mesh } from 'three';

export type Studio3DRegionCandidateKind = 'body-candidate' | 'wheel-candidate' | 'uncertain';

export interface Studio3DRegionCandidate {
  faceIndex: number;
  kind: Studio3DRegionCandidateKind;
  confidence: number;
}

export interface Studio3DRegionCandidateAnalysis {
  candidates: Studio3DRegionCandidate[];
  counts: Record<Studio3DRegionCandidateKind, number>;
  verticalAxis: 'x' | 'y' | 'z';
  lengthAxis: 'x' | 'y' | 'z';
}

const AXES = ['x', 'y', 'z'] as const;
type Axis = typeof AXES[number];

function component(vector: Vector3, axis: Axis): number {
  return vector[axis];
}

/**
 * Generates review-only spatial candidates. It deliberately does not claim
 * semantic segmentation: thresholds are based on the model bounds and need
 * human confirmation before they are used for material assignment.
 */
export function analyzeStudio3DRegionCandidates(mesh: Mesh): Studio3DRegionCandidateAnalysis | null {
  const position = mesh.geometry.getAttribute('position');
  const index = mesh.geometry.index;
  if (!position) return null;
  const faceCount = Math.floor((index?.count ?? position.count) / 3);
  if (faceCount === 0) return null;

  mesh.updateWorldMatrix(true, false);
  const bounds = new Box3().setFromObject(mesh);
  if (bounds.isEmpty()) return null;
  const size = bounds.getSize(new Vector3());
  const dimensions = AXES.map((axis) => ({ axis, size: component(size, axis) }))
    .sort((left, right) => left.size - right.size);
  const verticalAxis = dimensions[0]?.axis;
  const lengthAxis = dimensions[2]?.axis;
  const widthAxis = dimensions[1]?.axis;
  if (!verticalAxis || !lengthAxis || !widthAxis) return null;

  const min = bounds.min;
  const extent = (axis: Axis) => Math.max(component(size, axis), 1e-9);
  const center = bounds.getCenter(new Vector3());
  const candidates: Studio3DRegionCandidate[] = [];
  const counts: Studio3DRegionCandidateAnalysis['counts'] = {
    'body-candidate': 0,
    'wheel-candidate': 0,
    uncertain: 0,
  };
  const a = new Vector3();
  const b = new Vector3();
  const c = new Vector3();

  for (let faceIndex = 0; faceIndex < faceCount; faceIndex += 1) {
    const offset = faceIndex * 3;
    const ai = index ? index.getX(offset) : offset;
    const bi = index ? index.getX(offset + 1) : offset + 1;
    const ci = index ? index.getX(offset + 2) : offset + 2;
    if (ai >= position.count || bi >= position.count || ci >= position.count) continue;
    a.fromBufferAttribute(position, ai).applyMatrix4(mesh.matrixWorld);
    b.fromBufferAttribute(position, bi).applyMatrix4(mesh.matrixWorld);
    c.fromBufferAttribute(position, ci).applyMatrix4(mesh.matrixWorld);
    const point = a.add(b).add(c).multiplyScalar(1 / 3);
    if (![point.x, point.y, point.z].every(Number.isFinite)) continue;

    const vertical = (component(point, verticalAxis) - component(min, verticalAxis)) / extent(verticalAxis);
    const lateral = Math.abs(component(point, widthAxis) - component(center, widthAxis)) / (extent(widthAxis) * 0.5);
    const longitudinal = Math.abs(component(point, lengthAxis) - component(center, lengthAxis)) / (extent(lengthAxis) * 0.5);
    let kind: Studio3DRegionCandidateKind = 'uncertain';
    let confidence = 0.35;
    if (vertical < 0.44 && lateral > 0.45 && longitudinal > 0.2) {
      kind = 'wheel-candidate';
      confidence = vertical < 0.32 && lateral > 0.65 && longitudinal > 0.35 ? 0.68 : 0.52;
    } else if (vertical >= 0.22 && vertical <= 0.84 && longitudinal < 0.84) {
      kind = 'body-candidate';
      confidence = vertical >= 0.3 && vertical <= 0.76 && longitudinal < 0.65 ? 0.58 : 0.45;
    }
    candidates.push({ faceIndex, kind, confidence });
    counts[kind] += 1;
  }

  return { candidates, counts, verticalAxis, lengthAxis };
}
