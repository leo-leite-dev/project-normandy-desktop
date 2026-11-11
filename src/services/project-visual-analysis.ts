import type { ProjectVisualAnalysis, VisualPreviewRecord } from '../types';

export const VISUAL_PREVIEW_ANALYSIS_EVENT = 'normandy:analyze-visual-preview';

export interface VisualPreviewAnalysisRequest {
  preview: VisualPreviewRecord;
  resolve: (analysis: ProjectVisualAnalysis) => void;
  reject: (error: Error) => void;
}

export function requestVisualPreviewAnalysis(preview: VisualPreviewRecord): Promise<ProjectVisualAnalysis> {
  return new Promise((resolve, reject) => {
    const event = new CustomEvent<VisualPreviewAnalysisRequest>(VISUAL_PREVIEW_ANALYSIS_EVENT, {
      detail: { preview, resolve, reject },
      cancelable: true,
    });
    window.dispatchEvent(event);
    if (!event.defaultPrevented) reject(new Error('A análise de screenshot requer o contexto de projeto aberto.'));
  });
}
