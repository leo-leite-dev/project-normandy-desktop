// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  initializeStudio3DMaterialPresets, listStudio3DMaterials, saveStudio3DMaterial,
  STUDIO3D_MATERIALS_KEY,
} from './studio3d-materials';

describe('biblioteca local PBR do Estúdio 3D', () => {
  beforeEach(() => localStorage.clear());

  it('inicializa presets e persiste edição sem gravar nos Assets', () => {
    const presets = initializeStudio3DMaterialPresets();
    expect(presets.map(({ name }) => name)).toEqual(['Pintura metálica', 'Metal escovado', 'Borracha', 'Neon']);
    const saved = saveStudio3DMaterial({ ...presets[0]!, id: 'preset-user-copy', name: 'Azul revisado', metallic: 0.62 });
    expect(listStudio3DMaterials()).toContainEqual(saved);
    expect(localStorage.getItem(STUDIO3D_MATERIALS_KEY)).not.toContain('data:');
  });

  it('rejeita dados persistidos malformados e mantém o conteúdo original', () => {
    localStorage.setItem(STUDIO3D_MATERIALS_KEY, '[{"name":"inválido"}]');
    expect(() => listStudio3DMaterials()).toThrow(/não passou na validação/);
    expect(localStorage.getItem(STUDIO3D_MATERIALS_KEY)).toBe('[{"name":"inválido"}]');
  });

  it('rejeita valores PBR fora de 0–1', () => {
    expect(() => saveStudio3DMaterial({ id: 'bad', name: 'Ruim', baseColor: '#ffffff', metallic: 1.1, roughness: 0.5, emissive: '#000000' }))
      .toThrow(/valores PBR entre 0 e 1/);
  });
});
