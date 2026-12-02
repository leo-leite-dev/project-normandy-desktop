import type { Studio3DGlbRoundTripResult } from '../services/studio3d-glb-roundtrip';

interface Studio3DModelRoundTripPanelProps {
  filename: string;
  mime: string;
  componentCount: number;
  requiresP1Validation: boolean;
  p1Saved: boolean;
  p1Compatible: boolean;
  busy?: boolean;
  result?: Studio3DGlbRoundTripResult | null;
  error?: string | null;
  onExport: () => void;
}

export function Studio3DModelRoundTripPanel({
  filename, mime, componentCount, requiresP1Validation, p1Saved, p1Compatible,
  busy = false, result = null, error = null, onExport,
}: Studio3DModelRoundTripPanelProps) {
  const disabledReason = mime !== 'model/gltf-binary' ? 'O round-trip P2 aceita GLB binário v2.'
    : componentCount === 0 ? 'Associe componentes a nós reais antes de exportar.'
      : requiresP1Validation && !p1Saved ? 'Veículos precisam de uma associação P1 salva ao perfil mecânico.'
        : requiresP1Validation && !p1Compatible ? 'Carregue o perfil P1 e obtenha resultado compatível antes do round-trip.'
          : null;
  const allowed = disabledReason === null;

  return <section className="studio3d-roundtrip" aria-label="Round-trip GLB de componentes">
    <header className="studio3d-roundtrip__header">
      <div><strong>Etapa P2 · Exportar e reimportar GLB</strong><small>Cria uma nova versão content-addressed; a origem não é sobrescrita.</small></div>
      <button type="button" className="secondary-button" disabled={!allowed || busy} onClick={onExport}>
        {busy ? 'Exportando e comparando…' : 'Exportar + reimportar versão GLB'}
      </button>
    </header>
    <small className="studio3d-roundtrip__source">Origem: {filename} · {componentCount} componentes · hierarquia e metadados GLB</small>
    {disabledReason && <p className="studio3d-roundtrip__state" role="status">{disabledReason}</p>}
    {error && <p className="studio3d-roundtrip__error" role="alert">{error}</p>}
    {result && <div className={`studio3d-roundtrip__result studio3d-roundtrip__result--${result.status}`}
      role={result.status === 'preserved' ? 'status' : 'alert'} aria-label="Resultado da validação round-trip GLB">
      <strong>{result.status === 'preserved' ? 'Round-trip validado; nova versão reimportada' : result.status === 'warnings' ? 'Round-trip requer revisão; nenhuma nova versão foi gravada' : 'Round-trip bloqueado; nenhuma nova versão foi gravada'}</strong>
      <small>Meshes {result.sourceMeshCount} → {result.outputMeshCount} · meshes com materiais comparados {result.sourceMaterialSignatures} → {result.outputMaterialSignatures}
        {result.maxPositionDelta === null ? '' : ` · delta máximo de matriz ${result.maxPositionDelta.toExponential(2)}`}
      </small>
      {result.outputAssetId && <small>Novo GLB Asset ID/SHA-256: {result.outputAssetId}</small>}
      {result.checks.length > 0 && <ul>{result.checks.slice(0, 100).map((check, index) => <li key={`${check.code}:${index}`} className={`studio3d-roundtrip__check studio3d-roundtrip__check--${check.severity}`}>{check.message}</li>)}</ul>}
      <small>Preservação verificada no que é suportado pelo GLB e pelo round-trip P2. O contrato de metadados P2/P1 usa extras versionados do GLB.</small>
    </div>}
  </section>;
}
