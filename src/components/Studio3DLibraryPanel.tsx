import { Box, ImagePlus, LoaderCircle, RefreshCw } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectAsset, Studio3DItemType, Studio3DLibraryItem, Studio3DModelQualityStatus, Studio3DPipelineStatus, Studio3DPurpose } from '../types';
import { projectAssets } from '../services/project-assets';
import { chatAttachmentFromVerifiedProjectAsset } from '../services/asset-files';
import { associateStudio3DItemWithProject, listStudio3DItems, selectStudio3DItem, subscribeStudio3DLibrary } from '../services/studio3d-library';

const typeLabels: Record<Studio3DItemType, string> = {
  character: 'Personagem', creature: 'Criatura', vehicle: 'Veículo', object: 'Objeto', environment: 'Cenário', other: 'Outro',
};
const purposeLabels: Record<Studio3DPurpose, string> = {
  static: 'Estático', rigging: 'Objetivo futuro: rigging', animation: 'Objetivo futuro: animação', concept: 'Referência / conceito',
};
const statusLabels: Record<Studio3DPipelineStatus, string> = {
  awaiting_reference: 'Aguardando referência', ready_to_generate: 'Pronto para gerar', generating: 'Gerando',
  generated: 'Gerado', failed: 'Falhou', needs_review: 'Requer revisão',
};
const qualityLabels: Record<Studio3DModelQualityStatus, string> = {
  failed: 'Falhou', draft: 'Rascunho', improved: 'Melhorou', promising: 'Promissor',
  approved_for_retopology: 'Aprovado para retopo', rejected_for_animation: 'Reprovado para animação',
  low_fidelity: 'Baixa fidelidade (registro anterior)',
  needs_better_references: 'Requer melhores referências (registro anterior)',
  visually_validated: 'Validado visualmente (registro anterior)',
  ready_for_future_rig: 'Pronto para rig futuro (registro anterior)',
};
const referenceViewLabels = { front: 'Frente', rear: 'Traseira', side: 'Lateral', three_quarter: '3/4', other: 'Complementar' } as const;

function dateLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('pt-BR');
}

function StudioItemCard({ item, assetsById, activeProjectDirectory, nativeAvailable }: {
  item: Studio3DLibraryItem;
  assetsById: ReadonlyMap<string, ProjectAsset>;
  activeProjectDirectory: string;
  nativeAvailable: boolean;
}) {
  const [selectedModelAssetId, setSelectedModelAssetId] = useState<string | null>(null);
  const [importingModel, setImportingModel] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const modelFiles = item.modelFiles.map((version) => ({ version, asset: assetsById.get(version.assetId) }));
  const availableGlbs = modelFiles.filter(({ asset }) => asset?.fileAvailable && asset.mime === 'model/gltf-binary');
  const selectedModel = availableGlbs.find(({ version }) => version.assetId === selectedModelAssetId) ?? availableGlbs.at(-1) ?? null;
  const references = item.referenceAssetIds.map((assetId) => ({ assetId, asset: assetsById.get(assetId) }));
  const primaryReferenceAssetId = item.primaryReferenceAssetId ?? item.referenceAssetIds[0];

  async function importSelectedModelToProject() {
    setActionFeedback(null);
    if (!activeProjectDirectory.trim()) {
      setActionFeedback({ kind: 'error', message: 'Nenhum projeto ativo. Abra ou selecione um projeto antes de usar o modelo.' });
      return;
    }
    if (!nativeAvailable) {
      setActionFeedback({ kind: 'error', message: 'Importar um modelo para o projeto exige a janela Tauri Desktop.' });
      return;
    }
    if (!selectedModel?.asset) {
      setActionFeedback({ kind: 'error', message: 'Selecione uma versão GLB disponível deste item.' });
      return;
    }

    setImportingModel(true);
    let projectAsset: ProjectAsset | null = null;
    try {
      const personalFile = await projectAssets.read({ directory: '', personal: true }, selectedModel.version.assetId);
      if (personalFile.asset.profileId !== 'personal' || personalFile.asset.assetId !== selectedModel.version.assetId
        || personalFile.asset.sha256 !== selectedModel.version.assetId || personalFile.asset.mime !== 'model/gltf-binary') {
        throw new Error('O GLB pessoal não corresponde ao Asset ID/SHA-256 da versão selecionada.');
      }
      const attachment = await chatAttachmentFromVerifiedProjectAsset(personalFile);

      const projectScope = { directory: activeProjectDirectory, personal: false } as const;
      const existingAssets = await projectAssets.list(projectScope);
      const existing = existingAssets.find((asset) => asset.assetId === selectedModel.version.assetId);
      if (existing && !existing.fileAvailable) {
        throw new Error('O SHA-256 deste GLB já está registrado no projeto, mas o arquivo do Asset não está disponível. O original pessoal foi preservado.');
      }
      projectAsset = existing ?? await projectAssets.add(projectScope, attachment);
      if (projectAsset.assetId !== selectedModel.version.assetId || projectAsset.sha256 !== selectedModel.version.assetId
        || projectAsset.mime !== 'model/gltf-binary' || !projectAsset.fileAvailable) {
        throw new Error('O Asset do Projeto retornado não corresponde aos bytes originais da versão selecionada.');
      }
      associateStudio3DItemWithProject(item.id, activeProjectDirectory);
      setActionFeedback({
        kind: 'success',
        message: `${projectAsset.filename} está em Assets do Projeto (${projectAsset.assetId.slice(0, 12)}…). O Asset pessoal e as demais versões foram preservados; nenhum arquivo foi gravado na worktree.`,
      });
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : String(reason);
      setActionFeedback({
        kind: 'error',
        message: projectAsset
          ? `${projectAsset.filename} foi importado em Assets do Projeto, mas o vínculo do item não pôde ser salvo: ${message}`
          : message,
      });
    } finally {
      setImportingModel(false);
    }
  }

  return <article className="studio3d-library__item">
    <button type="button" className="studio3d-library__item-select" onClick={() => selectStudio3DItem(item.id)}>
      <strong>{item.name}</strong><small>{typeLabels[item.type]} · {purposeLabels[item.purpose]} · {dateLabel(item.createdAt)}</small>
      <span className={`studio3d-library__status studio3d-library__status--${item.status}`}>{statusLabels[item.status]}</span>
    </button>
    {references.length > 0 && <div className="studio3d-library__item-details">
      <strong>Referências · {references.length}</strong>
      {references.map(({ assetId, asset }) => <small key={assetId}>{asset?.filename ?? 'Asset pessoal indisponível'} · {referenceViewLabels[item.referenceViews?.[assetId] ?? 'other']}{assetId === primaryReferenceAssetId ? ' · PRINCIPAL' : ''} · {asset ? `Asset pessoal · SHA-256 ${asset.sha256.slice(0, 12)}…` : `assetId ${assetId.slice(0, 12)}…`}</small>)}
    </div>}
    <div className="studio3d-library__item-details">
      <strong>Arquivos do modelo · {modelFiles.length}</strong>
      {modelFiles.length > 0
        ? modelFiles.map(({ version, asset }) => <small key={version.assetId}>{asset?.filename ?? 'Arquivo pessoal indisponível'} · {version.source === 'generated' ? 'gerado' : 'importado'} · {qualityLabels[item.modelReviews?.[version.assetId]?.qualityStatus ?? 'draft']}{version.primaryReferenceAssetId ? ` · entrada ${version.primaryReferenceSource === 'prepared' ? 'preparada' : 'original'}: ${assetsById.get(version.primaryReferenceAssetId)?.filename ?? version.primaryReferenceAssetId.slice(0, 12)}` : ''} · SHA-256 {version.assetId.slice(0, 12)}…{item.modelReviews?.[version.assetId]?.observations ? ` · Obs.: ${item.modelReviews[version.assetId]?.observations}` : ''}</small>)
        : <small>Nenhum GLB/GLTF registrado. A geração ainda não está integrada.</small>}
    </div>
    <small className="studio3d-library__association">{item.projectAssociation ? `Projeto associado: ${item.projectAssociation}` : 'Sem projeto associado'}</small>
    {modelFiles.length > 0 && <label className="studio3d-library__model-choice"><span>GLB a usar no projeto</span><select aria-label={`GLB a usar no projeto de ${item.name}`} value={selectedModel?.version.assetId ?? ''} onChange={(event) => { setSelectedModelAssetId(event.currentTarget.value); setActionFeedback(null); }}>
      {modelFiles.map(({ version, asset }, index) => <option key={version.assetId} value={version.assetId} disabled={!asset?.fileAvailable || asset.mime !== 'model/gltf-binary'}>
        Versão {index + 1} · {asset?.filename ?? 'Asset pessoal indisponível'} · SHA-256 {version.assetId.slice(0, 12)}…
      </option>)}
    </select></label>}
    <button type="button" className="secondary-button" disabled={importingModel || !selectedModel}
      title={!selectedModel ? 'Este item não possui um GLB pessoal disponível.' : 'Importa uma cópia verificada para Assets do Projeto; mantém o original pessoal e as demais versões.'}
      onClick={() => void importSelectedModelToProject()}>
      {importingModel ? 'Importando GLB…' : 'Usar no projeto'}
    </button>
    {actionFeedback && <p className={actionFeedback.kind === 'success' ? 'studio3d-library__notice' : 'studio3d-library__error'} role={actionFeedback.kind === 'success' ? 'status' : 'alert'}>{actionFeedback.message}</p>}
  </article>;
}

export function Studio3DLibraryPanel({ activeProjectDirectory, nativeAvailable }: { activeProjectDirectory: string; nativeAvailable: boolean }) {
  const refreshRequestRef = useRef(0);
  const [items, setItems] = useState<Studio3DLibraryItem[]>([]);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const personalScope = useMemo(() => ({ directory: '', personal: true }), []);

  const refresh = useCallback(async () => {
    const request = ++refreshRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextItems = listStudio3DItems();
      const nextAssets = nativeAvailable ? await projectAssets.list(personalScope) : [];
      if (request !== refreshRequestRef.current) return;
      setItems(nextItems);
      setAssets(nextAssets);
    } catch (reason) {
      if (request !== refreshRequestRef.current) return;
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (request === refreshRequestRef.current) setLoading(false);
    }
  }, [nativeAvailable, personalScope]);

  useEffect(() => {
    void refresh();
    const unsubscribeLibrary = subscribeStudio3DLibrary(() => void refresh());
    const unsubscribeAssets = projectAssets.subscribe(personalScope, () => void refresh());
    return () => { unsubscribeLibrary(); unsubscribeAssets(); };
  }, [personalScope, refresh]);

  const assetsById = useMemo(() => new Map(assets.map((asset) => [asset.assetId, asset])), [assets]);
  const references = items.flatMap((item) => item.referenceAssetIds.map((assetId) => ({ item, asset: assetsById.get(assetId), assetId })));

  return <section className="studio3d-library" aria-label="Biblioteca do Estúdio 3D">
    <header className="studio3d-library__header">
      <div><span className="studio3d-library__icon"><Box size={17} /></span><div><h2>Biblioteca do Estúdio 3D</h2><small>{items.length} item(ns) · independente do projeto ativo</small></div></div>
      <button type="button" className="icon-button" aria-label="Atualizar biblioteca do Estúdio 3D" disabled={loading} onClick={() => void refresh()}><RefreshCw size={14} /></button>
    </header>
    <p className="studio3d-library__note">O índice do Estúdio referencia Assets pessoais por Asset ID/SHA-256. “Usar no projeto” importa uma cópia verificada para Assets do Projeto; o original pessoal e todas as versões são preservados, sem gravação automática na worktree.</p>
    {!activeProjectDirectory && <p className="studio3d-library__project" role="status">Sem projeto ativo. Abra ou selecione um projeto no topo antes de importar um GLB da biblioteca.</p>}
    {!nativeAvailable && <p className="studio3d-library__notice">Os arquivos binários ficam disponíveis na janela Tauri Desktop.</p>}
    {loading && <p className="studio3d-library__empty" role="status"><LoaderCircle size={13} className="spin" /> Carregando biblioteca…</p>}
    {error && <p className="studio3d-library__error" role="alert">{error}</p>}
    <details className="studio3d-library__section" open>
      <summary><span><ImagePlus size={14} /><strong>Referências</strong></span><small>{references.length}</small></summary>
      {references.length > 0 ? <ul className="studio3d-library__reference-list">{references.map(({ item, asset, assetId }) => <li key={`${item.id}:${assetId}`}>
        <button type="button" className="studio3d-library__reference" onClick={() => selectStudio3DItem(item.id)}>
          <ImagePlus size={14} /><span><strong>{asset?.filename ?? 'Asset pessoal indisponível'}</strong><small>{item.name} · {asset ? `${asset.mime} · SHA-256 ${asset.sha256.slice(0, 12)}…` : `assetId ${assetId.slice(0, 12)}…`}</small><small>Origem: Asset pessoal vinculado ao item</small></span>
        </button>
      </li>)}</ul> : <p className="studio3d-library__empty">As referências adicionadas a cada item aparecem aqui.</p>}
    </details>
    <details className="studio3d-library__section" open>
      <summary><span><Box size={14} /><strong>Meus modelos</strong></span><small>{items.length}</small></summary>
      {items.length > 0 ? <ul className="studio3d-library__items">{items.map((item) => <li key={item.id}>
        <StudioItemCard item={item} assetsById={assetsById} activeProjectDirectory={activeProjectDirectory} nativeAvailable={nativeAvailable} />
      </li>)}</ul> : <p className="studio3d-library__empty">Crie um item em Novo modelo 3D para iniciar sua biblioteca.</p>}
    </details>
  </section>;
}
