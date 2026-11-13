import { useCallback, useEffect, useState } from 'react';
import { open } from '@tauri-apps/plugin-dialog';
import { CheckCircle2, CircleAlert, FolderSearch, LoaderCircle, RefreshCw } from 'lucide-react';
import { studio3dTrellis, type Studio3DTrellisStatus } from '../services/studio3d-trellis';

export function Studio3DTrellisSetup({ nativeAvailable, onStatus }: { nativeAvailable: boolean; onStatus?: (status: Studio3DTrellisStatus) => void }) {
  const [status, setStatus] = useState<Studio3DTrellisStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refreshStatus = useCallback(async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await studio3dTrellis.status(); setStatus(next); onStatus?.(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível verificar o motor TRELLIS local.');
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    if (nativeAvailable) void refreshStatus();
  }, [nativeAvailable, refreshStatus]);

  async function configureExistingRuntime() {
    if (!nativeAvailable || busy) return;
    setError(null);
    let selected: string | string[] | null;
    try {
      selected = await open({
        directory: true,
        multiple: false,
        title: 'Selecionar a pasta existente do runtime TRELLIS.2',
      });
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'Não foi possível abrir o seletor de pasta.');
      return;
    }
    if (typeof selected !== 'string') return;

    setBusy(true);
    try {
      const next = await studio3dTrellis.configure(selected); setStatus(next); onStatus?.(next);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'A configuração local do motor TRELLIS falhou.');
      try { const next = await studio3dTrellis.status(); setStatus(next); onStatus?.(next); } catch { /* Keep the original configuration error. */ }
    } finally {
      setBusy(false);
    }
  }

  const availability = status?.status ?? 'absent';
  const StatusIcon = availability === 'available' ? CheckCircle2 : CircleAlert;
  const statusLabel = availability === 'available' ? 'ARQUIVOS ÍNTEGROS' : availability === 'invalid' ? 'CONFIGURAÇÃO INVÁLIDA' : 'NÃO CONFIGURADO';

  return <section className={`studio3d-trellis-setup studio3d-trellis-setup--${availability}`} aria-label="Motor local TRELLIS.2">
    <header className="studio3d-trellis-setup__header">
      <div><strong>Motor local TRELLIS.2</strong><small>Disponibilidade verificada separadamente; geração e acompanhamento no fluxo principal</small></div>
      <span className="studio3d-trellis-setup__badge" role="status">
        {busy ? <LoaderCircle className="spin" size={12} /> : <StatusIcon size={12} />}{busy ? 'VERIFICANDO' : statusLabel}
      </span>
    </header>
    <p>{!nativeAvailable ? 'A configuração do runtime requer a aplicação desktop nativa.' : busy && !status ? 'Verificando hashes do executável, DLLs e pesos Q4 locais…' : status?.message ?? error ?? 'O motor local ainda não foi verificado.'}</p>
    {status?.status === 'available' && <div className="studio3d-trellis-setup__details">
      <small>{status.version} · {status.backend} · Q4 · {status.gpuTarget}</small>
      <small>{status.verifiedFiles}/{status.totalFiles} arquivos verificados por SHA-256 · GPU obrigatória · sem fallback CPU</small>
      <code title={status.installationDirectory}>{status.installationDirectory}</code>
      <small>Perfil validado para a RX 6750 XT; esta verificação não consulta o hardware atual nem executa inferência.</small>
      <small>Workaround guardado para o processo TRELLIS, sem variável global: GGML_VK_DISABLE_INTEGER_DOT_PRODUCT=1.</small>
    </div>}
    {error && <p className="studio3d-trellis-setup__error" role="alert">{error}</p>}
    <div className="studio3d-trellis-setup__actions">
      <button type="button" className="secondary-button" disabled={!nativeAvailable || busy || availability !== 'absent'} onClick={() => void configureExistingRuntime()}>
        {busy ? <LoaderCircle className="spin" size={12} /> : <FolderSearch size={12} />}{availability === 'available' ? 'Runtime local configurado' : availability === 'invalid' ? 'Recursos inválidos preservados' : 'Localizar runtime e pesos existentes'}
      </button>
      <button type="button" className="icon-button" aria-label="Verificar integridade TRELLIS novamente" title="Verificar integridade novamente" disabled={!nativeAvailable || busy} onClick={() => void refreshStatus()}>
        {busy ? <LoaderCircle className="spin" size={12} /> : <RefreshCw size={12} />}
      </button>
    </div>
    <small className="studio3d-trellis-setup__note">Os arquivos selecionados são vinculados ao armazenamento local da Normandy sem cópia dos pesos e sem remover a origem. Licenças pendentes: nada é empacotado ou redistribuído.</small>
  </section>;
}
