import type { ProjectPreviewImage } from '../types';

const PROJECT_SCREENSHOT_ANALYSIS_EVENT = 'normandy:analyze-project-screenshot';

interface ScreenshotAnalysisRequest {
  image: ProjectPreviewImage;
  dataUrl: string;
  resolve: () => void;
  reject: (error: Error) => void;
}

function isProjectPreviewImage(value: unknown): value is ProjectPreviewImage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const image = value as Record<string, unknown>;
  return typeof image['filename'] === 'string' && image['filename'].length > 0 && image['filename'].length <= 512
    && typeof image['relativePath'] === 'string' && image['relativePath'].length <= 2_048
    && ['image/png', 'image/jpeg', 'image/webp'].includes(String(image['mime']))
    && typeof image['size'] === 'number' && Number.isSafeInteger(image['size']) && image['size'] > 0 && image['size'] <= 20 * 1024 * 1024
    && typeof image['modifiedAt'] === 'number' && Number.isSafeInteger(image['modifiedAt']) && image['modifiedAt'] >= 0;
}

function isScreenshotDataUrl(value: unknown, image: ProjectPreviewImage): value is string {
  if (typeof value !== 'string' || value.length > 28 * 1024 * 1024) return false;
  const prefix = `data:${image.mime};base64,`;
  return value.startsWith(prefix) && /^[A-Za-z0-9+/]+={0,2}$/.test(value.slice(prefix.length));
}

export function requestProjectScreenshotAnalysis(image: ProjectPreviewImage, dataUrl: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const event = new CustomEvent<ScreenshotAnalysisRequest>(PROJECT_SCREENSHOT_ANALYSIS_EVENT, {
      detail: { image, dataUrl, resolve, reject },
      cancelable: true,
    });
    window.dispatchEvent(event);
    if (!event.defaultPrevented) reject(new Error('A análise de screenshot requer uma sessão de projeto ativa.'));
  });
}

export function listenForProjectScreenshotAnalysis(
  handler: (image: ProjectPreviewImage, dataUrl: string) => Promise<void>,
): () => void {
  const listener = (event: Event) => {
    const request = (event as CustomEvent<unknown>).detail;
    if (!request || typeof request !== 'object' || Array.isArray(request)) return;
    const detail = request as Partial<ScreenshotAnalysisRequest>;
    if (!isProjectPreviewImage(detail.image) || !isScreenshotDataUrl(detail.dataUrl, detail.image)
      || typeof detail.resolve !== 'function' || typeof detail.reject !== 'function') return;
    event.preventDefault();
    const resolve = detail.resolve;
    const reject = detail.reject;
    void handler(detail.image, detail.dataUrl).then(resolve, (reason: unknown) => {
      reject(reason instanceof Error ? reason : new Error('A análise da screenshot falhou.'));
    });
  };
  window.addEventListener(PROJECT_SCREENSHOT_ANALYSIS_EVENT, listener);
  return () => window.removeEventListener(PROJECT_SCREENSHOT_ANALYSIS_EVENT, listener);
}
