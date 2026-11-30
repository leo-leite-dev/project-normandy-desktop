import { Box } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { ProjectAsset } from '../types';
import { decodeModelAssetDataUrl } from '../services/model-asset';
import { projectAssets } from '../services/project-assets';

const personalScope = { directory: '', personal: true } as const;

function matchesAsset(file: Awaited<ReturnType<typeof projectAssets.read>>, asset: ProjectAsset): boolean {
  return file.asset.profileId === 'personal' && file.asset.assetId === asset.assetId
    && file.asset.sha256 === asset.sha256 && file.asset.sha256 === asset.assetId
    && file.dataUrl.startsWith(`data:${file.asset.mime};base64,`);
}

export function Studio3DModelThumbnail({ modelAsset, referenceAsset }: {
  modelAsset: ProjectAsset | null;
  referenceAsset: ProjectAsset | null;
}) {
  const containerRef = useRef<HTMLDivElement>(null);
  const [nearViewport, setNearViewport] = useState(false);
  const [preview, setPreview] = useState<{ assetId: string; dataUrl: string; alt: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const modelId = modelAsset?.fileAvailable && modelAsset.mime === 'model/gltf-binary' ? modelAsset.assetId : null;
  const referenceId = referenceAsset?.fileAvailable && referenceAsset.mime.startsWith('image/') ? referenceAsset.assetId : null;

  useEffect(() => {
    const target = containerRef.current;
    if (!target || nearViewport) return;
    if (typeof IntersectionObserver === 'undefined') {
      setNearViewport(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry?.isIntersecting) return;
      setNearViewport(true);
      observer.disconnect();
    }, { rootMargin: '100px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [nearViewport]);

  useEffect(() => {
    setPreview(null);
    if (!nearViewport) return;
    let active = true;
    setLoading(false);
    setLoading(true);
    let releaseRenderer: (() => Promise<void>) | null = null;
    const loadPreview = async () => {
      if (modelId && modelAsset) {
        try {
          const { getStudio3DThumbnail, renderStudio3DThumbnail, retainStudio3DThumbnailRenderer } = await import('../services/studio3d-thumbnails');
          if (!active) return;
          releaseRenderer = retainStudio3DThumbnailRenderer();
          const cached = getStudio3DThumbnail(modelId);
          if (cached) {
            if (active) setPreview({ assetId: modelId, dataUrl: cached, alt: modelAsset.filename });
            if (active) setLoading(false);
            return;
          }
          const file = await projectAssets.read(personalScope, modelId);
          if (!matchesAsset(file, modelAsset) || file.asset.mime !== 'model/gltf-binary') {
            throw new Error('O GLB não corresponde ao Asset pessoal verificado.');
          }
          const bytes = decodeModelAssetDataUrl({ filename: file.asset.filename, mime: file.asset.mime, dataUrl: file.dataUrl });
          const dataUrl = await renderStudio3DThumbnail(modelId, bytes);
          if (active) {
            setPreview({ assetId: modelId, dataUrl, alt: `Miniatura de ${file.asset.filename}` });
            setLoading(false);
          }
          return;
        } catch {
          // Uma miniatura de referência é o fallback para modelos inválidos ou indisponíveis.
        }
      }
      if (referenceId && referenceAsset) {
        try {
          const file = await projectAssets.read(personalScope, referenceId);
          if (!matchesAsset(file, referenceAsset) || !file.asset.mime.startsWith('image/')) {
            throw new Error('A imagem de referência não corresponde ao Asset pessoal verificado.');
          }
          if (active) setPreview({ assetId: referenceId, dataUrl: file.dataUrl, alt: `Referência ${file.asset.filename}` });
        } catch {
          if (active) setPreview(null);
        }
      }
      if (active) setLoading(false);
    };
    void loadPreview();
    return () => {
      active = false;
      if (releaseRenderer) void releaseRenderer();
    };
  }, [nearViewport, modelId, modelAsset, referenceId, referenceAsset]);

  return <div className="studio3d-library__thumbnail" ref={containerRef} aria-label="Miniatura do modelo">
    {preview ? <img key={preview.assetId} src={preview.dataUrl} alt={preview.alt} />
      : <span className={loading ? 'studio3d-library__thumbnail-placeholder studio3d-library__thumbnail-placeholder--loading' : 'studio3d-library__thumbnail-placeholder'}>
        <Box size={22} strokeWidth={1.5} />
      </span>}
  </div>;
}
