import { BoxGeometry, BufferGeometry, Mesh, MeshBasicMaterial } from 'three';
import { describe, expect, it } from 'vitest';
import { analyzeStudio3DRegionCandidates } from './studio3d-region-candidates';

describe('analyzeStudio3DRegionCandidates', () => {
  it('classifies faces as spatial candidates with explicit confidence below semantic certainty', () => {
    const mesh = new Mesh(new BoxGeometry(1, 2, 3), new MeshBasicMaterial());
    const result = analyzeStudio3DRegionCandidates(mesh);

    expect(result).not.toBeNull();
    expect(result?.verticalAxis).toBe('x');
    expect(result?.lengthAxis).toBe('z');
    expect(result?.candidates).toHaveLength(12);
    expect(result?.counts.uncertain).toBeGreaterThan(0);
    expect(result?.candidates.every(({ confidence }) => confidence > 0 && confidence < 0.7)).toBe(true);
    expect(Object.values(result?.counts ?? {}).reduce((sum, count) => sum + count, 0)).toBe(12);
  });

  it('returns null when geometry has no faces', () => {
    const geometry = new BufferGeometry();
    const mesh = new Mesh(geometry, new MeshBasicMaterial());
    expect(analyzeStudio3DRegionCandidates(mesh)).toBeNull();
  });
});
