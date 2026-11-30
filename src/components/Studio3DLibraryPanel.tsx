import { Box, EllipsisVertical, ImagePlus, Link2Off, LoaderCircle, Plus, RefreshCw, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ProjectAsset, Studio3DItemType, Studio3DLibraryItem, Studio3DModelQualityStatus, Studio3DPipelineStatus, Studio3DPurpose } from '../types';
import { projectAssets } from '../services/project-assets';
import { Studio3DModelThumbnail } from './Studio3DModelThumbnail';
import { chatAttachmentFromVerifiedProjectAsset } from '../services/asset-files';
import { studio3dPerspectiveLabel, studio3dReferencePurposeLabel } from '../services/studio3d-asset-contracts';
import {
  associateStudio3DItemWithProject, deleteStudio3DItem, disassociateStudio3DItemFromProject,
  listStudio3DItems, planStudio3DItemDeletion, selectStudio3DItem, subscribeStudio3DLibrary,
  type Studio3DItemDeletionPlan,
} from '../services/studio3d-library';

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
type DeleteConfirmation = Studio3DItemDeletionPlan & { assetFingerprint: string };

function deletionAssetFingerprint(plan: Studio3DItemDeletionPlan, assetsById: ReadonlyMap<string, ProjectAsset>): string {
  return plan.exclusiveModelAssetIds.map((assetId) => {
    const asset = assetsById.get(assetId);
    return [assetId, asset?.sha256, asset?.mime, asset?.fileAvailable, asset?.referenceCount, asset?.exports.length, asset?.filename].join(':');
  }).join('|');
}

function dateLabel(timestamp: number): string {
  return new Date(timestamp).toLocaleDateString('pt-BR');
}

function StudioItemCard({ item, assetsById, activeProjectDirectory, nativeAvailable, selected, selectedModelAssetId, deleting, onSelectItem, onSelectModel, onUnlinkProject, onRequestDelete }: {
  item: Studio3DLibraryItem;
  assetsById: ReadonlyMap<string, ProjectAsset>;
  activeProjectDirectory: string;
  nativeAvailable: boolean;
  selected: boolean;
  selectedModelAssetId: string | null;
  deleting: boolean;
  onSelectItem: (itemId: string) => void;
  onSelectModel: (itemId: string, assetId: string) => void;
  onUnlinkProject: (item: Studio3DLibraryItem) => void;
  onRequestDelete: (itemId: string) => void;
}) {
  const [localSelectedModelAssetId, setLocalSelectedModelAssetId] = useState<string | null>(null);
  const [importingModel, setImportingModel] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'success' | 'error'; message: string } | null>(null);
  const modelFiles = item.modelFiles.map((version) => ({ version, asset: assetsById.get(version.assetId) }));
  const availableGlbs = modelFiles.filter(({ asset }) => asset?.fileAvailable && asset.mime === 'model/gltf-binary');
  const selectedModel = availableGlbs.find(({ version }) => version.assetId === (selectedModelAssetId ?? localSelectedModelAssetId)) ?? availableGlbs.at(-1) ?? null;
  const references = item.referenceAssetIds.map((assetId) => ({ assetId, asset: assetsById.get(assetId) }));
  const primaryReferenceAssetId = item.primaryReferenceAssetId ?? item.referenceAssetIds[0];
  const thumbnailReference = references.find(({ assetId, asset }) => assetId === primaryReferenceAssetId && asset?.mime.startsWith('image/'))?.asset
    ?? references.find(({ asset }) => asset?.mime.startsWith('image/'))?.asset ?? null;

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
    <details className="studio3d-library__item-actions">
      <summary aria-label={`Ações de ${item.name}`}><EllipsisVertical size={17} /></summary>
      <div role="menu" aria-label={`Ações de ${item.name}`}>
        {item.projectAssociation && <button type="button" role="menuitem" onClick={(event) => {
          event.currentTarget.closest('details')?.removeAttribute('open');
          onUnlinkProject(item);
        }}><Link2Off size={14} /> Remover vínculo com projeto</button>}
        <button type="button" role="menuitem" disabled={deleting} onClick={(event) => {
          event.currentTarget.closest('details')?.removeAttribute('open');
          onRequestDelete(item.id);
        }}><Trash2 size={14} /> Excluir definitivamente</button>
      </div>
    </details>
    <button type="button" className="studio3d-library__item-select" aria-pressed={selected} onClick={() => { onSelectItem(item.id); selectStudio3DItem(item.id); }}>
      <Studio3DModelThumbnail modelAsset={selectedModel?.asset ?? null} referenceAsset={thumbnailReference} />
      <span className="studio3d-library__item-select-copy"><strong>{item.name}</strong><small>{typeLabels[item.type]} · {purposeLabels[item.purpose]} · {dateLabel(item.createdAt)}</small>
        <span className={`studio3d-library__status studio3d-library__status--${item.status}`}>{statusLabels[item.status]}</span>
      </span>
    </button>
    {references.length > 0 && <div className="studio3d-library__item-details">
      <strong>Referências · {references.length}</strong>
      {references.map(({ assetId, asset }) => <small key={assetId}>{asset?.filename ?? 'Asset pessoal indisponível'} · {studio3dPerspectiveLabel(item.referenceMetadata?.[assetId]?.perspective ?? item.referenceViews?.[assetId] ?? 'other')}{item.referenceMetadata?.[assetId] ? ` · ${studio3dReferencePurposeLabel(item.referenceMetadata[assetId]?.purpose ?? 'geometry_and_appearance')} · prioridade ${item.referenceMetadata[assetId]?.priority}` : ''}{assetId === primaryReferenceAssetId ? ' · PRINCIPAL' : ''} · {asset ? `Asset pessoal · SHA-256 ${asset.sha256.slice(0, 12)}…` : `assetId ${assetId.slice(0, 12)}…`}</small>)}
    </div>}
    <div className="studio3d-library__item-details">
      <strong>Arquivos do modelo · {modelFiles.length}</strong>
      {modelFiles.length > 0
        ? modelFiles.map(({ version, asset }) => <small key={version.assetId}>{asset?.filename ?? 'Arquivo pessoal indisponível'} · {version.source === 'refined' ? 'refinada · aprovação visual' : version.source === 'generated' ? 'gerado' : 'importado'} · {qualityLabels[item.modelReviews?.[version.assetId]?.qualityStatus ?? 'draft']}{version.geometryRefinement ? ` · deriva de ${version.geometryRefinement.sourceOperationId} · pai SHA-256 ${version.geometryRefinement.parentGlbSha256.slice(0, 12)}…` : ''}{version.primaryReferenceAssetId ? ` · entrada ${version.primaryReferenceSource === 'prepared' ? 'preparada' : 'original'}: ${assetsById.get(version.primaryReferenceAssetId)?.filename ?? version.primaryReferenceAssetId.slice(0, 12)}` : ''} · SHA-256 {version.assetId.slice(0, 12)}…{item.modelReviews?.[version.assetId]?.observations ? ` · Obs.: ${item.modelReviews[version.assetId]?.observations}` : ''}</small>)
        : <small>Nenhum GLB/GLTF registrado. A geração ainda não está integrada.</small>}
    </div>
    <small className="studio3d-library__association">{item.projectAssociation ? `Projeto associado: ${item.projectAssociation}` : 'Sem projeto associado'}</small>
    {modelFiles.length > 0 && <label className="studio3d-library__model-choice"><span>Versão selecionada</span><select aria-label={`Versão do modelo ${item.name}`} value={selectedModel?.version.assetId ?? ''} onChange={(event) => { setLocalSelectedModelAssetId(event.currentTarget.value); onSelectModel(item.id, event.currentTarget.value); setActionFeedback(null); }}>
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

export function Studio3DLibraryPanel({ activeProjectDirectory, nativeAvailable, selectedItemId = null, selectedModelAssetId = null, onSelectItem, onSelectModel, onNewModel }: {
  activeProjectDirectory: string;
  nativeAvailable: boolean;
  selectedItemId?: string | null;
  selectedModelAssetId?: string | null;
  onSelectItem?: (itemId: string) => void;
  onSelectModel?: (itemId: string, assetId: string) => void;
  onNewModel?: () => void;
}) {
  const refreshRequestRef = useRef(0);
  const [items, setItems] = useState<Studio3DLibraryItem[]>([]);
  const [assets, setAssets] = useState<ProjectAsset[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [actionFeedback, setActionFeedback] = useState<{ kind: 'status' | 'alert'; message: string } | null>(null);
  const [deleteConfirmation, setDeleteConfirmation] = useState<DeleteConfirmation | null>(null);
  const [deletingItemId, setDeletingItemId] = useState<string | null>(null);
  const cancelDeleteButtonRef = useRef<HTMLButtonElement>(null);
  const personalScope = useMemo(() => ({ directory: '', personal: true }), []);

  const refresh = useCallback(async () => {
    const request = ++refreshRequestRef.current;
    setLoading(true);
    setError(null);
    try {
      const nextItems = listStudio3DItems();
      const needsPersonalAssets = nextItems.some((item) => item.referenceAssetIds.length > 0 || item.modelFiles.length > 0);
      if (request !== refreshRequestRef.current) return;
      setItems(nextItems);
      const nextAssets = nativeAvailable && needsPersonalAssets ? await projectAssets.list(personalScope) : [];
      if (request !== refreshRequestRef.current) return;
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
  const filteredItems = items.filter((item) => item.name.toLocaleLowerCase('pt-BR').includes(search.trim().toLocaleLowerCase('pt-BR')));
  const modelListContent = filteredItems.length > 0 ? <ul className="studio3d-library__items">{filteredItems.map((item) => <li key={item.id}>
    <StudioItemCard item={item} assetsById={assetsById} activeProjectDirectory={activeProjectDirectory} nativeAvailable={nativeAvailable}
      selected={item.id === selectedItemId} selectedModelAssetId={item.id === selectedItemId ? selectedModelAssetId : null}
      deleting={deletingItemId === item.id}
      onSelectItem={(itemId) => onSelectItem?.(itemId)} onSelectModel={(itemId, assetId) => onSelectModel?.(itemId, assetId)}
      onUnlinkProject={unlinkProject} onRequestDelete={requestItemDeletion} />
  </li>)}</ul> : <p className="studio3d-library__empty">{search.trim() ? 'Nenhum modelo corresponde à busca.' : 'Crie um item para iniciar sua biblioteca.'}</p>;

  useEffect(() => {
    if (!deleteConfirmation) return;
    cancelDeleteButtonRef.current?.focus();
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !deletingItemId) setDeleteConfirmation(null);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [deleteConfirmation, deletingItemId]);

  function unlinkProject(item: Studio3DLibraryItem) {
    try {
      disassociateStudio3DItemFromProject(item.id);
      setActionFeedback({ kind: 'status', message: `Vínculo com o projeto removido de “${item.name}”. Assets do Projeto e versões pessoais foram preservados.` });
    } catch (reason) {
      setActionFeedback({ kind: 'alert', message: reason instanceof Error ? reason.message : 'Não foi possível remover o vínculo do projeto.' });
    }
  }

  function requestItemDeletion(itemId: string) {
    try {
      setActionFeedback(null);
      const plan = planStudio3DItemDeletion(itemId);
      setDeleteConfirmation({ ...plan, assetFingerprint: deletionAssetFingerprint(plan, assetsById) });
    } catch (reason) {
      setActionFeedback({ kind: 'alert', message: reason instanceof Error ? reason.message : 'Não foi possível preparar a exclusão do modelo.' });
    }
  }

  async function confirmItemDeletion() {
    const confirmation = deleteConfirmation;
    if (!confirmation || deletingItemId) return;
    setDeletingItemId(confirmation.item.id);
    setActionFeedback(null);
    try {
      const currentPlan = planStudio3DItemDeletion(confirmation.item.id);
      const latestAssets = nativeAvailable ? await projectAssets.list(personalScope) : [];
      const latestAssetsById = new Map(latestAssets.map((asset) => [asset.assetId, asset]));
      const latestFingerprint = deletionAssetFingerprint(currentPlan, latestAssetsById);
      if (currentPlan.item.updatedAt !== confirmation.item.updatedAt
        || currentPlan.exclusiveModelAssetIds.join(':') !== confirmation.exclusiveModelAssetIds.join(':')
        || currentPlan.preservedModelAssetIds.join(':') !== confirmation.preservedModelAssetIds.join(':')
        || latestFingerprint !== confirmation.assetFingerprint) {
        setDeleteConfirmation({ ...currentPlan, assetFingerprint: latestFingerprint });
        setActionFeedback({ kind: 'alert', message: 'Os vínculos do modelo mudaram enquanto a confirmação estava aberta. Revise a lista atual antes de confirmar novamente.' });
        return;
      }

      const assetsToPurge = currentPlan.exclusiveModelAssetIds.flatMap((assetId) => {
        const asset = latestAssetsById.get(assetId);
        return asset?.profileId === 'personal' && asset.fileAvailable
          && ['model/gltf-binary', 'model/gltf+json'].includes(asset.mime)
          && asset.referenceCount === 0 && asset.exports.length === 0 ? [asset] : [];
      });
      const purgeIds = new Set(assetsToPurge.map((asset) => asset.assetId));
      const preservedIds = new Set([
        ...currentPlan.preservedModelAssetIds,
        ...currentPlan.exclusiveModelAssetIds.filter((assetId) => !purgeIds.has(assetId)),
      ]);

      deleteStudio3DItem(confirmation.item.id);
      setDeleteConfirmation(null);
      const purgeFailures: string[] = [];
      let removedFiles = 0;
      const { forgetStudio3DThumbnail } = assetsToPurge.length > 0
        ? await import('../services/studio3d-thumbnails')
        : { forgetStudio3DThumbnail: () => undefined };
      for (const asset of assetsToPurge) {
        try {
          await projectAssets.deleteUnreferencedPersonalModel(personalScope, asset.assetId);
          forgetStudio3DThumbnail(asset.assetId);
          removedFiles += 1;
        } catch (reason) {
          preservedIds.add(asset.assetId);
          purgeFailures.push(`${asset.filename}: ${reason instanceof Error ? reason.message : String(reason)}`);
        }
      }
      setActionFeedback({
        kind: purgeFailures.length > 0 ? 'alert' : 'status',
        message: `“${confirmation.item.name}” foi removido da biblioteca. ${removedFiles} arquivo(s) exclusivo(s) removido(s); ${preservedIds.size} versão(ões) compartilhada(s), indisponível(is) ou com vínculos foram preservadas. Referências originais e cópias dos projetos não foram alteradas.${purgeFailures.length ? ` Detalhes: ${purgeFailures.join(' · ')}` : ''}`,
      });
      await refresh();
    } catch (reason) {
      setActionFeedback({ kind: 'alert', message: reason instanceof Error ? reason.message : 'Não foi possível excluir o modelo da biblioteca.' });
    } finally {
      setDeletingItemId(null);
    }
  }

  return <section className="studio3d-library studio3d-library--workspace" aria-label="Biblioteca do Estúdio 3D">
    <header className="studio3d-library__header">
      <div><span className="studio3d-library__icon"><Box size={17} /></span><div><h2>Meus modelos</h2><small>{items.length} modelo(s) · biblioteca pessoal</small></div></div>
      <div className="studio3d-library__header-actions">
        {onNewModel && <button type="button" className="secondary-button" onClick={onNewModel}><Plus size={13} /> Novo modelo</button>}
        <button type="button" className="icon-button" aria-label="Atualizar biblioteca do Estúdio 3D" disabled={loading} onClick={() => void refresh()}><RefreshCw size={14} /></button>
      </div>
    </header>
    <label className="studio3d-library__search"><Search size={14} aria-hidden="true" /><input type="search" value={search} onChange={(event) => setSearch(event.currentTarget.value)} placeholder="Buscar modelo…" aria-label="Buscar modelo" /></label>
    {actionFeedback && <p className={`studio3d-library__action-feedback studio3d-library__action-feedback--${actionFeedback.kind}`} role={actionFeedback.kind}>{actionFeedback.message}</p>}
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
    {onNewModel
      ? <section className="studio3d-library__section studio3d-library__models-section" aria-label="Lista de Meus modelos">
        {modelListContent}
      </section>
      : <details className="studio3d-library__section" open>
        <summary><span><Box size={14} /><strong>Meus modelos</strong></span><small>{items.length}</small></summary>
        {modelListContent}
      </details>}
    {deleteConfirmation && <div className="studio3d-library__delete-backdrop">
      <section className="studio3d-library__delete-dialog" role="alertdialog" aria-modal="true" aria-labelledby="studio3d-delete-title" aria-describedby="studio3d-delete-description">
        <h2 id="studio3d-delete-title">Excluir modelo da biblioteca?</h2>
        <p id="studio3d-delete-description">Confirme a exclusão definitiva de <strong>“{deleteConfirmation.item.name}”</strong>. O registro e as versões deste modelo sairão da biblioteca.</p>
        <div className="studio3d-library__delete-assets">
          <strong>Arquivos GLB/GLTF exclusivos elegíveis para remoção</strong>
          {deleteConfirmation.exclusiveModelAssetIds.length > 0
            ? <ul>{deleteConfirmation.exclusiveModelAssetIds.map((assetId) => {
              const asset = assetsById.get(assetId);
              const eligible = asset?.profileId === 'personal' && asset.fileAvailable
                && ['model/gltf-binary', 'model/gltf+json'].includes(asset.mime)
                && asset.referenceCount === 0 && asset.exports.length === 0;
              return <li key={assetId}>{asset?.filename ?? `Asset ${assetId.slice(0, 12)}…`}{eligible ? ' · arquivo será removido' : ' · arquivo será preservado (indisponível ou com vínculos)'}</li>;
            })}</ul>
            : <p>Nenhum arquivo exclusivo elegível para remoção.</p>}
        </div>
        <p>Imagens de referência originais, modelos compartilhados, arquivos com histórico/exportações e cópias em projetos serão preservados.</p>
        <div className="studio3d-library__delete-actions">
          <button type="button" className="secondary-button" ref={cancelDeleteButtonRef} disabled={deletingItemId !== null} onClick={() => setDeleteConfirmation(null)}>Cancelar</button>
          <button type="button" className="studio3d-library__delete-confirm" disabled={deletingItemId !== null} onClick={() => void confirmItemDeletion()}>
            {deletingItemId ? 'Excluindo…' : 'Excluir definitivamente'}
          </button>
        </div>
      </section>
    </div>}
  </section>;
}
