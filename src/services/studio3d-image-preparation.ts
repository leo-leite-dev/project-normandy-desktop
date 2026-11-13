const ANALYSIS_MAX_SIDE = 192;
const PREPARED_CANVAS_SIDE = 1024;
const MAX_DECODED_PIXELS = 80_000_000;
const SIMPLE_BACKGROUND_MAX_DEVIATION = 42;
const BACKGROUND_COLOR_DISTANCE = 52;

export interface Studio3DPreparationOptions {
  cropToObject: boolean;
  removeBackground: boolean;
}

export interface Studio3DImageAssessment {
  width: number;
  height: number;
  hasTransparency: boolean;
  backgroundComplexity: 'simple-border' | 'busy-border' | 'transparent' | 'unknown';
  backgroundDeviation: number | null;
  backgroundRemovalPossible: boolean;
  objectOccupancy: number | null;
  centerOffset: number | null;
  touchesImageEdge: boolean | null;
  warnings: string[];
}

export interface Studio3DPreparedImage {
  file: File;
  assessment: Studio3DImageAssessment;
  backgroundRemoved: boolean;
  croppedAndCentered: boolean;
  width: number;
  height: number;
}

export interface Studio3DPixelAssessment {
  assessment: Studio3DImageAssessment;
  sampleWidth: number;
  sampleHeight: number;
  foregroundMask: Uint8Array | null;
  bounds: { left: number; top: number; right: number; bottom: number } | null;
}

function edgePixels(width: number, height: number): number[] {
  const indices = new Set<number>();
  for (let x = 0; x < width; x += 1) {
    indices.add(x);
    indices.add((height - 1) * width + x);
  }
  for (let y = 0; y < height; y += 1) {
    indices.add(y * width);
    indices.add(y * width + width - 1);
  }
  return [...indices];
}

export function assessStudio3DPixelSample(
  width: number,
  height: number,
  rgba: Uint8ClampedArray,
  sourceWidth = width,
  sourceHeight = height,
): Studio3DPixelAssessment {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1
    || !Number.isSafeInteger(sourceWidth) || !Number.isSafeInteger(sourceHeight) || sourceWidth < 1 || sourceHeight < 1
    || width * height * 4 !== rgba.length) throw new Error('A amostra de pixels da referência está malformada.');

  const total = width * height;
  const transparentPixels = new Uint8Array(total);
  let transparentCount = 0;
  for (let pixel = 0; pixel < total; pixel += 1) {
    if (rgba[pixel * 4 + 3]! < 248) {
      transparentPixels[pixel] = 1;
      transparentCount += 1;
    }
  }
  const hasTransparency = transparentCount / total > 0.01;
  const edges = edgePixels(width, height);
  const mean = [0, 0, 0];
  for (const pixel of edges) for (let channel = 0; channel < 3; channel += 1) mean[channel]! += rgba[pixel * 4 + channel]!;
  for (let channel = 0; channel < 3; channel += 1) mean[channel]! /= edges.length;
  const variance = edges.reduce((sum, pixel) => {
    const deltaR = rgba[pixel * 4]! - mean[0]!;
    const deltaG = rgba[pixel * 4 + 1]! - mean[1]!;
    const deltaB = rgba[pixel * 4 + 2]! - mean[2]!;
    return sum + (deltaR * deltaR + deltaG * deltaG + deltaB * deltaB) / 3;
  }, 0) / edges.length;
  const backgroundDeviation = Math.sqrt(variance);
  const simpleBorder = !hasTransparency && backgroundDeviation <= SIMPLE_BACKGROUND_MAX_DEVIATION;
  const foregroundMask = hasTransparency || simpleBorder ? new Uint8Array(total) : null;

  if (foregroundMask && hasTransparency) {
    for (let pixel = 0; pixel < total; pixel += 1) foregroundMask[pixel] = transparentPixels[pixel] ? 0 : 1;
  } else if (foregroundMask) {
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let head = 0;
    let tail = 0;
    const addBackground = (pixel: number) => {
      if (visited[pixel]) return;
      const offset = pixel * 4;
      const deltaR = rgba[offset]! - mean[0]!;
      const deltaG = rgba[offset + 1]! - mean[1]!;
      const deltaB = rgba[offset + 2]! - mean[2]!;
      const distance = Math.sqrt(deltaR * deltaR + deltaG * deltaG + deltaB * deltaB);
      if (distance > BACKGROUND_COLOR_DISTANCE) return;
      visited[pixel] = 1;
      queue[tail++] = pixel;
    };
    for (const pixel of edges) addBackground(pixel);
    while (head < tail) {
      const pixel = queue[head++]!;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      if (x > 0) addBackground(pixel - 1);
      if (x + 1 < width) addBackground(pixel + 1);
      if (y > 0) addBackground(pixel - width);
      if (y + 1 < height) addBackground(pixel + width);
    }
    for (let pixel = 0; pixel < total; pixel += 1) foregroundMask[pixel] = visited[pixel] ? 0 : 1;
  }

  let left = width, top = height, right = -1, bottom = -1, foreground = 0;
  if (foregroundMask) for (let pixel = 0; pixel < total; pixel += 1) {
    if (!foregroundMask[pixel]) continue;
    const x = pixel % width;
    const y = Math.floor(pixel / width);
    left = Math.min(left, x); top = Math.min(top, y);
    right = Math.max(right, x); bottom = Math.max(bottom, y);
    foreground += 1;
  }
  const bounds = right >= left && bottom >= top ? { left, top, right: right + 1, bottom: bottom + 1 } : null;
  const bboxWidth = bounds ? bounds.right - bounds.left : width;
  const bboxHeight = bounds ? bounds.bottom - bounds.top : height;
  const objectOccupancy = foregroundMask && bounds ? (bboxWidth * bboxHeight) / total : null;
  const centerOffset = bounds ? Math.max(
    Math.abs((bounds.left + bounds.right) / (2 * width) - 0.5),
    Math.abs((bounds.top + bounds.bottom) / (2 * height) - 0.5),
  ) : null;
  const touchesImageEdge = bounds ? bounds.left <= width * 0.015 || bounds.top <= height * 0.015
    || bounds.right >= width * 0.985 || bounds.bottom >= height * 0.985 : null;
  const backgroundComplexity: Studio3DImageAssessment['backgroundComplexity'] = hasTransparency ? 'transparent'
    : simpleBorder ? 'simple-border' : 'busy-border';
  const warnings: string[] = [];
  if (Math.max(sourceWidth, sourceHeight) < 512) warnings.push('A referência tem resolução pequena; detalhes finos podem se perder.');
  if (!hasTransparency && !simpleBorder) warnings.push('Variação forte nas bordas: o fundo pode ser complexo; a remoção automática não será aplicada com confiança.');
  if (objectOccupancy !== null && objectOccupancy < 0.18) warnings.push('O objeto ocupa uma área pequena; aproxime-o no enquadramento.');
  if (centerOffset !== null && centerOffset > 0.17) warnings.push('O objeto parece fora do centro do quadro.');
  if (touchesImageEdge) warnings.push('O objeto parece encostar na borda e pode estar parcialmente cortado.');
  return {
    assessment: {
      width: sourceWidth, height: sourceHeight, hasTransparency, backgroundComplexity,
      backgroundDeviation: Number(backgroundDeviation.toFixed(1)),
      backgroundRemovalPossible: Boolean(foregroundMask && bounds && foreground < total * 0.97),
      objectOccupancy: objectOccupancy === null ? null : Number(objectOccupancy.toFixed(3)),
      centerOffset: centerOffset === null ? null : Number(centerOffset.toFixed(3)),
      touchesImageEdge, warnings,
    },
    sampleWidth: width,
    sampleHeight: height,
    foregroundMask,
    bounds,
  };
}

function canvasBlob(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('Não foi possível criar a imagem PNG preparada.')), 'image/png');
  });
}

export async function analyzeStudio3DImage(dataUrl: string): Promise<Studio3DImageAssessment> {
  let bitmap: ImageBitmap | null = null;
  try {
    const response = await fetch(dataUrl);
    if (!response.ok) throw new Error('A imagem de referência não pôde ser lida para análise local.');
    bitmap = await createImageBitmap(await response.blob());
    if (bitmap.width * bitmap.height > MAX_DECODED_PIXELS) throw new Error('A imagem excede o limite seguro de análise de 80 megapixels.');
    const scale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const width = Math.max(1, Math.round(bitmap.width * scale));
    const height = Math.max(1, Math.round(bitmap.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const context = canvas.getContext('2d', { willReadFrequently: true });
    if (!context) throw new Error('Canvas 2D não está disponível para analisar a referência local.');
    context.drawImage(bitmap, 0, 0, width, height);
    return assessStudio3DPixelSample(width, height, context.getImageData(0, 0, width, height).data, bitmap.width, bitmap.height).assessment;
  } finally {
    bitmap?.close();
  }
}

export async function prepareStudio3DImage(
  dataUrl: string,
  filename: string,
  options: Studio3DPreparationOptions,
): Promise<Studio3DPreparedImage> {
  let bitmap: ImageBitmap | null = null;
  try {
    const response = await fetch(dataUrl);
    if (!response.ok) throw new Error('A referência original não pôde ser decodificada no WebView.');
    bitmap = await createImageBitmap(await response.blob());
    if (bitmap.width * bitmap.height > MAX_DECODED_PIXELS) throw new Error('A referência excede o limite seguro de 80 megapixels para preparação local.');
    const sampleScale = Math.min(1, ANALYSIS_MAX_SIDE / Math.max(bitmap.width, bitmap.height));
    const sampleWidth = Math.max(1, Math.round(bitmap.width * sampleScale));
    const sampleHeight = Math.max(1, Math.round(bitmap.height * sampleScale));
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = sampleWidth;
    sampleCanvas.height = sampleHeight;
    const sampleContext = sampleCanvas.getContext('2d', { willReadFrequently: true });
    if (!sampleContext) throw new Error('Canvas 2D não está disponível para analisar a referência local.');
    sampleContext.drawImage(bitmap, 0, 0, sampleWidth, sampleHeight);
    const sampled = assessStudio3DPixelSample(
      sampleWidth,
      sampleHeight,
      sampleContext.getImageData(0, 0, sampleWidth, sampleHeight).data,
      bitmap.width,
      bitmap.height,
    );

    const sourceCanvas = document.createElement('canvas');
    sourceCanvas.width = bitmap.width;
    sourceCanvas.height = bitmap.height;
    const sourceContext = sourceCanvas.getContext('2d');
    if (!sourceContext) throw new Error('Canvas 2D não está disponível para preparar a imagem local.');
    sourceContext.drawImage(bitmap, 0, 0);
    let backgroundRemoved = false;
    if (options.removeBackground && sampled.foregroundMask && sampled.bounds) {
      const maskCanvas = document.createElement('canvas');
      maskCanvas.width = sampleWidth;
      maskCanvas.height = sampleHeight;
      const maskContext = maskCanvas.getContext('2d');
      if (!maskContext) throw new Error('Não foi possível criar a máscara de fundo local.');
      const maskPixels = maskContext.createImageData(sampleWidth, sampleHeight);
      for (let index = 0; index < sampled.foregroundMask.length; index += 1) {
        const offset = index * 4;
        maskPixels.data[offset] = 255;
        maskPixels.data[offset + 1] = 255;
        maskPixels.data[offset + 2] = 255;
        maskPixels.data[offset + 3] = sampled.foregroundMask[index] ? 255 : 0;
      }
      maskContext.putImageData(maskPixels, 0, 0);
      const fullSizeMask = document.createElement('canvas');
      fullSizeMask.width = bitmap.width;
      fullSizeMask.height = bitmap.height;
      const fullMaskContext = fullSizeMask.getContext('2d');
      if (!fullMaskContext) throw new Error('Não foi possível escalar a máscara de fundo local.');
      fullMaskContext.imageSmoothingEnabled = true;
      fullMaskContext.drawImage(maskCanvas, 0, 0, bitmap.width, bitmap.height);
      sourceContext.globalCompositeOperation = 'destination-in';
      sourceContext.drawImage(fullSizeMask, 0, 0);
      sourceContext.globalCompositeOperation = 'source-over';
      backgroundRemoved = sampled.assessment.backgroundRemovalPossible;
    }

    let crop = { left: 0, top: 0, right: bitmap.width, bottom: bitmap.height };
    if (options.cropToObject && sampled.bounds && sampled.foregroundMask) {
      const padX = (sampled.bounds.right - sampled.bounds.left) * 0.10;
      const padY = (sampled.bounds.bottom - sampled.bounds.top) * 0.10;
      crop = {
        left: Math.max(0, Math.floor((sampled.bounds.left - padX) / sampleWidth * bitmap.width)),
        top: Math.max(0, Math.floor((sampled.bounds.top - padY) / sampleHeight * bitmap.height)),
        right: Math.min(bitmap.width, Math.ceil((sampled.bounds.right + padX) / sampleWidth * bitmap.width)),
        bottom: Math.min(bitmap.height, Math.ceil((sampled.bounds.bottom + padY) / sampleHeight * bitmap.height)),
      };
    }
    const cropWidth = Math.max(1, crop.right - crop.left);
    const cropHeight = Math.max(1, crop.bottom - crop.top);
    const scale = Math.min(PREPARED_CANVAS_SIDE * 0.82 / cropWidth, PREPARED_CANVAS_SIDE * 0.82 / cropHeight);
    const drawWidth = cropWidth * scale;
    const drawHeight = cropHeight * scale;
    const outputCanvas = document.createElement('canvas');
    outputCanvas.width = PREPARED_CANVAS_SIDE;
    outputCanvas.height = PREPARED_CANVAS_SIDE;
    const outputContext = outputCanvas.getContext('2d');
    if (!outputContext) throw new Error('Canvas 2D não está disponível para compor a imagem preparada.');
    outputContext.clearRect(0, 0, PREPARED_CANVAS_SIDE, PREPARED_CANVAS_SIDE);
    outputContext.drawImage(sourceCanvas, crop.left, crop.top, cropWidth, cropHeight,
      (PREPARED_CANVAS_SIDE - drawWidth) / 2, (PREPARED_CANVAS_SIDE - drawHeight) / 2, drawWidth, drawHeight);
    const blob = await canvasBlob(outputCanvas);
    const basename = filename.replace(/\.[^.]+$/, '').replace(/[^a-zA-Z0-9_-]+/g, '-').slice(0, 110) || 'referencia';
    const file = new File([blob], `${basename}-preparada.png`, { type: 'image/png' });
    return {
      file, assessment: sampled.assessment, backgroundRemoved, croppedAndCentered: options.cropToObject,
      width: outputCanvas.width, height: outputCanvas.height,
    };
  } finally {
    bitmap?.close();
  }
}
