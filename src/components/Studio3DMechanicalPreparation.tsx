import { useEffect, useMemo, useState } from 'react';
import type { Studio3DComponentDefinition, Studio3DGeometryNodeBinding, Studio3DMechanicalPreparation } from '../types';
import { analyzeStudio3DMechanicalFit, parseStudio3DMechanicalProfileFile, type ParsedStudio3DMechanicalProfile, type Studio3DMechanicalAnalysis } from '../services/studio3d-mechanical-profile';

interface Studio3DMechanicalPreparationProps {
  assetId: string;
  components: readonly Studio3DComponentDefinition[];
  nodes: readonly Studio3DGeometryNodeBinding[];
  savedPreparation?: Studio3DMechanicalPreparation;
  onSave: (preparation: Studio3DMechanicalPreparation | null) => void;
  onAnalysisChange?: (analysis: Studio3DMechanicalAnalysis | null) => void;
  saving?: boolean;
  error?: string | null;
}

function hasSameAssignments(
  saved: Studio3DMechanicalPreparation | undefined,
  loaded: ParsedStudio3DMechanicalProfile | null,
  assignments: Readonly<Record<string, string>>,
): boolean {
  if (!saved || !loaded || saved.profileSha256 !== loaded.sha256
    || saved.profileId !== loaded.profile.profileId || saved.profileVersion !== loaded.profile.version) return false;
  return JSON.stringify(saved.wheelMountAssignments) === JSON.stringify(assignments);
}

export function Studio3DMechanicalPreparation({
  assetId, components, nodes, savedPreparation, onSave, onAnalysisChange, saving = false, error = null,
}: Studio3DMechanicalPreparationProps) {
  const [loadedProfile, setLoadedProfile] = useState<ParsedStudio3DMechanicalProfile | null>(null);
  const [assignments, setAssignments] = useState<Record<string, string>>({});
  const [profileError, setProfileError] = useState<string | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);
  const wheelComponents = components.filter((component) => component.componentType === 'wheel');
  const mounts = loadedProfile?.profile.wheelMounts ?? [];
  const mountIds = new Set(mounts.map((mount) => mount.id));
  const assignmentValues = Object.values(assignments);
  const assignmentsComplete = Boolean(loadedProfile)
    && wheelComponents.length > 0
    && wheelComponents.length === mounts.length
    && wheelComponents.every((component) => mountIds.has(assignments[component.id] ?? ''))
    && assignmentValues.length === wheelComponents.length
    && new Set(assignmentValues).size === assignmentValues.length;
  const analysis = useMemo(() => loadedProfile && assignmentsComplete
    ? analyzeStudio3DMechanicalFit(loadedProfile.profile, components, nodes, assignments, assetId)
    : null, [assetId, assignments, assignmentsComplete, components, loadedProfile, nodes]);
  const saved = hasSameAssignments(savedPreparation, loadedProfile, assignments);
  const boundsSummary = analysis?.actualBounds
    ? analysis.actualBounds.min.map((value, index) => `${value.toFixed(3)}…${analysis.actualBounds!.max[index]!.toFixed(3)} m`).join(' · ')
    : null;

  useEffect(() => {
    onAnalysisChange?.(analysis);
    return () => onAnalysisChange?.(null);
  }, [analysis, onAnalysisChange]);

  const loadProfile = async (file: File | undefined) => {
    setProfileError(null);
    setLoadedProfile(null);
    setAssignments({});
    if (!file) return;
    setLoadingProfile(true);
    try {
      const parsed = await parseStudio3DMechanicalProfileFile(file);
      setLoadedProfile(parsed);
      if (savedPreparation && savedPreparation.profileSha256 === parsed.sha256
        && savedPreparation.profileId === parsed.profile.profileId
        && savedPreparation.profileVersion === parsed.profile.version) {
        setAssignments({ ...savedPreparation.wheelMountAssignments });
      }
    } catch (reason) {
      setProfileError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setLoadingProfile(false);
    }
  };

  const savePreparation = () => {
    if (!loadedProfile || !assignmentsComplete) return;
    onSave({
      profileId: loadedProfile.profile.profileId,
      profileName: loadedProfile.profile.name,
      profileVersion: loadedProfile.profile.version,
      profileSha256: loadedProfile.sha256,
      wheelMountAssignments: { ...assignments },
      savedAt: Date.now(),
    });
  };

  return <section className="studio3d-mechanical" aria-label="Preparação mecânica do veículo" data-model-asset-id={assetId}>
    <header className="studio3d-mechanical__header">
      <div><strong>Preparação mecânica · P1</strong><small>Perfil externo somente leitura · sem simulação nem alteração de parâmetros físicos</small></div>
      <button type="button" className="secondary-button" disabled={saving || !assignmentsComplete || saved} onClick={savePreparation}>
        {saving ? 'Salvando…' : saved ? 'Associações salvas' : 'Salvar associações'}
      </button>
    </header>

    <label className="studio3d-mechanical__profile-file">
      <span>Perfil mecânico JSON</span>
      <input type="file" accept=".json,application/json" aria-label="Selecionar perfil mecânico externo" disabled={loadingProfile}
        onChange={(event) => { const file = event.currentTarget.files?.[0]; event.currentTarget.value = ''; void loadProfile(file); }} />
    </label>
    <small className="studio3d-mechanical__note">Schema v1: unidades em metros e coordenadas no frame local do GLB. O perfil original nunca é editado. Só hash, identificação e associações são persistidos; recarregue o JSON após reabrir para repetir a análise.</small>
    {loadingProfile && <p className="studio3d-mechanical__state" role="status">Lendo e validando perfil externo…</p>}
    {profileError && <p className="studio3d-mechanical__error" role="alert">{profileError}</p>}
    {error && <p className="studio3d-mechanical__error" role="alert">{error}</p>}

    {loadedProfile && <>
      <div className="studio3d-mechanical__profile" aria-label="Perfil mecânico carregado">
        <strong>{loadedProfile.profile.name} · v{loadedProfile.profile.version}</strong>
        <small>ID {loadedProfile.profile.profileId} · {loadedProfile.filename} · SHA-256 {loadedProfile.sha256}</small>
        <small>{loadedProfile.profile.wheelMounts.length} pontos de roda · frame GLB local · m · folga requerida {loadedProfile.profile.requiredClearance.toFixed(3)} m</small>
      </div>

      {wheelComponents.length === 0 && <p className="studio3d-mechanical__error" role="alert">O GLB não tem componentes classificados como roda. Crie/associe os componentes no editor acima antes de validar.</p>}
      {wheelComponents.length !== mounts.length && wheelComponents.length > 0 && <p className="studio3d-mechanical__error" role="alert">O perfil contém {mounts.length} pontos e este GLB tem {wheelComponents.length} componentes de roda; não é possível validar a montagem completa.</p>}
      {wheelComponents.map((component) => {
        const currentMountId = assignments[component.id] ?? '';
        return <label className="studio3d-mechanical__assignment" key={component.id}>
          <span>{component.name}</span>
          <select aria-label={`Ponto de montagem para ${component.name}`} value={currentMountId} disabled={saving}
            onChange={(event) => {
              const mountId = event.currentTarget.value;
              setAssignments((current) => ({ ...current, [component.id]: mountId }));
            }}>
            <option value="">Selecione um ponto externo</option>
            {mounts.map((mount) => {
              const assignedElsewhere = Object.entries(assignments).some(([componentId, mountId]) => componentId !== component.id && mountId === mount.id);
              return <option key={mount.id} value={mount.id} disabled={assignedElsewhere}>{mount.name} · {mount.id}</option>;
            })}
          </select>
        </label>;
      })}

      {!assignmentsComplete && wheelComponents.length > 0 && wheelComponents.length === mounts.length
        && <p className="studio3d-mechanical__state" role="status">Associe cada roda a um ponto distinto para calcular a compatibilidade.</p>}

      {analysis && <div className={`studio3d-mechanical__result studio3d-mechanical__result--${analysis.status}`}
        role={analysis.status === 'incompatible' ? 'alert' : 'status'} aria-label="Resultado da verificação mecânica">
        <strong>{analysis.status === 'compatible' ? 'Compatível dentro dos limites do perfil' : analysis.status === 'warnings' ? 'Revisão necessária — possíveis interferências' : 'Incompatibilidade detectada'}</strong>
        {boundsSummary && <small>Bounds calculados X/Y/Z: {boundsSummary}</small>}
        <ul>{analysis.checks.map((check, index) => <li key={`${check.code}:${check.componentId ?? ''}:${check.mountId ?? ''}:${index}`} className={`studio3d-mechanical__check studio3d-mechanical__check--${check.severity}`}>
          {check.message}
        </li>)}</ul>
        <small>Folgas verificadas como varredura contínua de AABBs; alertas são conservadores e não equivalem a interseção exata de triângulos.</small>
      </div>}
    </>}

    {savedPreparation && !loadedProfile && <p className="studio3d-mechanical__state" role="status">
      Associação salva: {savedPreparation.profileName} · v{savedPreparation.profileVersion} · SHA-256 {savedPreparation.profileSha256}. Selecione o perfil externo novamente para revalidar.
    </p>}
    <small className="studio3d-mechanical__note">Nenhum parâmetro mecânico é escrito ou ajustado. Bounds/interferências só geram diagnóstico; confirme o contrato e a folga com o responsável pelo destino.</small>
  </section>;
}
