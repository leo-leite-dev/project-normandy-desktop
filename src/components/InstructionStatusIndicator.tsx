import { AlertTriangle, BadgeCheck, CircleHelp, FileSearch, X } from 'lucide-react';
import { useState } from 'react';
import type { InstructionContextStatus, InstructionContextState } from '../types';

interface Props { status: InstructionContextStatus | null; personal: boolean; nativeAvailable: boolean; onRetry: () => Promise<void> }

const labels: Record<InstructionContextState, string> = {
  confirmed: 'Carregamento confirmado',
  unconfirmed: 'AGENTS.md encontrado',
  error: 'Problema nas instruções',
  none: 'Nenhum arquivo AGENTS aplicável',
};

function dateLabel(timestamp: number | null): string {
  if (timestamp === null || !Number.isFinite(timestamp)) return 'Atualização não informada';
  return new Date(timestamp).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
}

function StatusIcon({ state }: { state: InstructionContextState | 'checking' }) {
  if (state === 'confirmed') return <BadgeCheck size={13} />;
  if (state === 'error') return <AlertTriangle size={13} />;
  if (state === 'checking') return <CircleHelp size={13} />;
  return <FileSearch size={13} />;
}

export function InstructionStatusIndicator({ status, personal, nativeAvailable, onRetry }: Props) {
  const [open, setOpen] = useState(false);
  const [retrying, setRetrying] = useState(false);
  if (!nativeAvailable) return null;
  const state = status?.state ?? 'checking';
  const label = status ? labels[status.state] : 'Verificando instruções';
  const indicatorLabel = personal && status?.state === 'none' ? 'Instruções isoladas' : label;
  async function retry() {
    setRetrying(true);
    try { await onRetry(); }
    finally { setRetrying(false); }
  }
  return <>
    <button type="button" className={`instruction-status instruction-status--${state}`} onClick={() => setOpen(true)} aria-haspopup="dialog" aria-label={`${indicatorLabel}. Ver detalhes`} title={indicatorLabel}>
      <StatusIcon state={state} /><span>{indicatorLabel}</span>
    </button>
    {open && <div className="dialog-backdrop instruction-status-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setOpen(false); }}>
      <section className="settings-dialog instruction-status-dialog" role="dialog" aria-modal="true" aria-labelledby="instruction-status-title">
        <header><div><span className="eyebrow">EVIDÊNCIA DO OPENCODE V2</span><h2 id="instruction-status-title">Instruções da sessão</h2></div><button type="button" className="icon-button" onClick={() => setOpen(false)} aria-label="Fechar detalhes das instruções"><X size={16} /></button></header>
        {!status ? <p className="provider-settings__empty">Verificando sessão, diretório e arquivos aplicáveis…</p> : <>
          <div className="instruction-status-dialog__context">
            <p><strong>{personal ? 'Workspace pessoal isolado' : 'Projeto selecionado'}</strong><code>{status.selectedDirectory}</code></p>
            <p><strong>Diretório da sessão</strong><code>{status.workingDirectory ?? 'Ainda não confirmado'}</code></p>
            <p><strong>Sessão</strong><code>{status.sessionId ?? 'Nenhuma sessão selecionada'}</code></p>
            <p><strong>Agente na última resposta</strong><code>{status.agentId ?? 'Ainda não observado nesta sessão'}</code></p>
            {status.agentMessageId && <p><strong>Resposta OpenCode</strong><code>{status.agentMessageId}{status.agentRequestId ? ` · requisição ${status.agentRequestId}` : ''}</code></p>}
          </div>
          <h3>Arquivos de instrução encontrados</h3>
          {status.files.length ? <ul className="instruction-status-dialog__files">{status.files.map((file) => <li key={`${file.origin}:${file.path}`}>
            <strong>{file.origin}</strong><code>{file.path}</code><small>{file.appliesToSessionDirectory ? 'No caminho do diretório da sessão' : 'Em subdiretório; aplicabilidade depende de o agente trabalhar nessa pasta'} · {file.sizeBytes.toLocaleString('pt-BR')} bytes · modificado em {dateLabel(file.modifiedAt)}</small>
            {file.changedAfterLastRequest && <span className="instruction-status-dialog__changed">Atualizado desde a última requisição; a API não confirma sua aplicação ao contexto.</span>}
          </li>)}</ul> : <p className="instruction-status-dialog__empty">{personal ? 'Nenhum AGENTS.md de projeto aplicável foi encontrado no workspace pessoal. O perfil pessoal permanece isolado dos projetos.' : 'Nenhum AGENTS.md aplicável foi encontrado no diretório de trabalho e em seus diretórios ancestrais.'}</p>}
          {status.problems.length > 0 && <div className="instruction-status-dialog__problems"><strong>Problemas encontrados</strong><ul>{status.problems.map((problem, index) => <li key={`${index}:${problem}`}>{problem}</li>)}</ul></div>}
          <div className={`instruction-status-dialog__confirmation instruction-status-dialog__confirmation--${status.state}`} role="status">
            <strong>{labels[status.state]}</strong>
            <p>{status.state === 'none'
              ? 'Não há AGENTS.md de projeto para o OpenCode carregar neste contexto.'
              : status.state === 'error'
                ? 'Não foi possível validar com segurança todo o contexto desta sessão.'
              : status.state === 'confirmed'
                  ? 'O OpenCode forneceu evidência explícita do carregamento para esta requisição.'
                  : 'AGENTS.md foi encontrado no escopo indicado. A documentação do OpenCode descreve o carregamento automático, mas a API v2 não informa quais arquivos foram incluídos no contexto de cada requisição.'}</p>
            <small>Verificação local em {dateLabel(status.checkedAt)} · {status.confirmationSource}</small>
          </div>
          <div className="instruction-status-dialog__actions"><button type="button" className="secondary-button" onClick={() => void retry()} disabled={retrying}>{retrying ? 'Verificando…' : 'Tentar novamente'}</button></div>
        </>}
      </section>
    </div>}
  </>;
}
