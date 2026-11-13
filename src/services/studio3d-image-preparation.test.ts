import { describe, expect, it } from 'vitest';
import { assessStudio3DPixelSample } from './studio3d-image-preparation';

function rgbaImage(width: number, height: number, background: [number, number, number, number]): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let pixel = 0; pixel < width * height; pixel += 1) {
    data.set(background, pixel * 4);
  }
  return data;
}

function setPixel(data: Uint8ClampedArray, width: number, x: number, y: number, color: [number, number, number, number]): void {
  data.set(color, (y * width + x) * 4);
}

describe('heurísticas locais de preparação de referências', () => {
  it('isola uma silhueta com fundo uniforme e mede ocupação/centralização', () => {
    const data = rgbaImage(8, 8, [0, 0, 0, 255]);
    for (let y = 3; y <= 4; y += 1) for (let x = 3; x <= 4; x += 1) setPixel(data, 8, x, y, [240, 90, 20, 255]);
    const result = assessStudio3DPixelSample(8, 8, data);

    expect(result.assessment.backgroundComplexity).toBe('simple-border');
    expect(result.assessment.backgroundRemovalPossible).toBe(true);
    expect(result.assessment.objectOccupancy).toBe(0.063);
    expect(result.assessment.centerOffset).toBe(0);
    expect(result.assessment.warnings).toContain('A referência tem resolução pequena; detalhes finos podem se perder.');
  });

  it('avalia resolução pelas dimensões da imagem original, não pela amostra reduzida', () => {
    const data = rgbaImage(8, 8, [0, 0, 0, 255]);
    const result = assessStudio3DPixelSample(8, 8, data, 1774, 887);

    expect(result.assessment.width).toBe(1774);
    expect(result.assessment.height).toBe(887);
    expect(result.assessment.warnings).not.toContain('A referência tem resolução pequena; detalhes finos podem se perder.');
  });

  it('classifica variação alta no fundo como incerta e não autoriza recorte automático', () => {
    const data = rgbaImage(8, 8, [0, 0, 0, 255]);
    const edges = new Set<number>();
    for (let i = 0; i < 8; i += 1) { edges.add(i); edges.add(7 * 8 + i); edges.add(i * 8); edges.add(i * 8 + 7); }
    for (const pixel of edges) setPixel(data, 8, pixel % 8, Math.floor(pixel / 8), pixel % 2 === 0 ? [0, 0, 0, 255] : [255, 255, 255, 255]);
    const result = assessStudio3DPixelSample(8, 8, data);

    expect(result.assessment.backgroundComplexity).toBe('busy-border');
    expect(result.assessment.backgroundRemovalPossible).toBe(false);
    expect(result.foregroundMask).toBeNull();
    expect(result.assessment.warnings.some((warning) => warning.includes('fundo pode ser complexo'))).toBe(true);
  });

  it('assinala transparência e objetos que encostam no limite como possível corte', () => {
    const data = rgbaImage(8, 8, [0, 0, 0, 0]);
    for (let x = 0; x < 4; x += 1) setPixel(data, 8, x, 4, [255, 40, 0, 255]);
    const result = assessStudio3DPixelSample(8, 8, data);

    expect(result.assessment.backgroundComplexity).toBe('transparent');
    expect(result.assessment.touchesImageEdge).toBe(true);
    expect(result.assessment.warnings.some((warning) => warning.includes('parcialmente cortado'))).toBe(true);
  });
});
