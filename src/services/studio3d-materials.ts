export interface Studio3DMaterial {
  id: string;
  name: string;
  baseColor: string;
  metallic: number;
  roughness: number;
  emissive: string;
  updatedAt: number;
}

export const STUDIO3D_MATERIALS_KEY = 'normandy:studio-3d-materials:v1';

export const STUDIO3D_MATERIAL_PRESETS: readonly Omit<Studio3DMaterial, 'id' | 'updatedAt'>[] = [
  { name: 'Pintura metálica', baseColor: '#159dcc', metallic: 0.78, roughness: 0.24, emissive: '#000000' },
  { name: 'Metal escovado', baseColor: '#a8b4c1', metallic: 1, roughness: 0.38, emissive: '#000000' },
  { name: 'Borracha', baseColor: '#171b20', metallic: 0, roughness: 0.88, emissive: '#000000' },
  { name: 'Neon', baseColor: '#c721ed', metallic: 0.15, roughness: 0.24, emissive: '#b315dc' },
];

const hexColor = /^#[0-9a-f]{6}$/i;

function validateMaterial(value: unknown): value is Studio3DMaterial {
  if (!value || typeof value !== 'object') return false;
  const material = value as Partial<Studio3DMaterial>;
  return typeof material.id === 'string' && material.id.length <= 80
    && typeof material.name === 'string' && material.name.trim().length > 0 && material.name.length <= 80
    && typeof material.baseColor === 'string' && hexColor.test(material.baseColor)
    && typeof material.emissive === 'string' && hexColor.test(material.emissive)
    && typeof material.metallic === 'number' && Number.isFinite(material.metallic) && material.metallic >= 0 && material.metallic <= 1
    && typeof material.roughness === 'number' && Number.isFinite(material.roughness) && material.roughness >= 0 && material.roughness <= 1
    && typeof material.updatedAt === 'number' && Number.isFinite(material.updatedAt);
}

export function listStudio3DMaterials(): Studio3DMaterial[] {
  if (typeof localStorage === 'undefined') return [];
  const raw = localStorage.getItem(STUDIO3D_MATERIALS_KEY);
  if (!raw) return [];
  let parsed: unknown;
  try { parsed = JSON.parse(raw); }
  catch { throw new Error('A biblioteca local de materiais está malformada; os dados foram preservados.'); }
  if (!Array.isArray(parsed) || parsed.length > 200 || !parsed.every(validateMaterial)) {
    throw new Error('A biblioteca local de materiais não passou na validação; os dados foram preservados.');
  }
  return parsed.map((material) => ({ ...material }));
}

function save(materials: readonly Studio3DMaterial[]): void {
  if (typeof localStorage === 'undefined') throw new Error('Armazenamento local indisponível.');
  localStorage.setItem(STUDIO3D_MATERIALS_KEY, JSON.stringify(materials));
}

export function saveStudio3DMaterial(input: Omit<Studio3DMaterial, 'updatedAt'>): Studio3DMaterial {
  const candidate = { ...input, updatedAt: Date.now() };
  if (!validateMaterial(candidate)) throw new Error('Confira nome, cores e valores PBR entre 0 e 1.');
  const materials = listStudio3DMaterials();
  const index = materials.findIndex((material) => material.id === candidate.id);
  if (index < 0 && materials.length >= 200) throw new Error('A biblioteca comporta até 200 materiais.');
  if (index < 0) materials.push(candidate);
  else materials[index] = candidate;
  save(materials);
  return { ...candidate };
}

export function createStudio3DMaterialId(): string {
  return `mat-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
}

export function initializeStudio3DMaterialPresets(): Studio3DMaterial[] {
  const current = listStudio3DMaterials();
  if (current.length > 0) return current;
  const presets = STUDIO3D_MATERIAL_PRESETS.map((preset, index) => ({
    ...preset, id: `preset-${index + 1}`, updatedAt: 0,
  }));
  save(presets);
  return presets;
}
