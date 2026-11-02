import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { openUrl } from '@tauri-apps/plugin-opener';
import { isTauri } from '@tauri-apps/api/core';
import { useEffect, useRef, useState, type FormEvent } from 'react';

export const PRIVACY_CONTACT = 'sillencex@outlook.com';

interface Props {
  onClose: () => void;
  visualTestMode?: boolean;
}

const SUBJECT = 'Denúncia de resposta de IA — Normandy Desktop';

export function ReportDialog({ onClose, visualTestMode = false }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const descriptionRef = useRef<HTMLTextAreaElement>(null);
  const [description, setDescription] = useState('');
  const [includeExcerpt, setIncludeExcerpt] = useState(false);
  const [excerpt, setExcerpt] = useState('');
  const [status, setStatus] = useState<string | null>(null);
  const [emailUnavailable, setEmailUnavailable] = useState(false);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!dialog.open) dialog.showModal();
    descriptionRef.current?.focus();
    return () => { if (dialog.open) dialog.close(); };
  }, []);

  async function openEmailDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const problem = description.trim();
    if (!problem) {
      setStatus('Descreva o problema antes de abrir o e-mail.');
      descriptionRef.current?.focus();
      return;
    }

    const body = [
      'Denúncia voluntária de conteúdo gerado por IA no Normandy Desktop.',
      'Desenvolvedor: CypherSoft.',
      '',
      'Descrição do problema:',
      problem,
      ...(includeExcerpt && excerpt.trim()
        ? ['', 'Trecho da resposta incluído com autorização explícita:', excerpt.trim()]
        : []),
      '',
      'Nenhum outro conteúdo da conversa, projeto ou arquivo foi anexado pelo Normandy Desktop.',
    ].join('\n');
    const mailto = `mailto:${PRIVACY_CONTACT}?subject=${encodeURIComponent(SUBJECT)}&body=${encodeURIComponent(body)}`;

    setStatus('Solicitando ao Windows que abra um rascunho de e-mail…');
    setEmailUnavailable(false);
    if (!isTauri()) {
      setEmailUnavailable(true);
      setStatus('Prévia web: abrir e-mail requer a janela nativa Normandy. Copie o contato para continuar manualmente.');
      return;
    }
    try {
      await openUrl(mailto);
      setStatus('Rascunho solicitado ao Windows. Revise e envie no seu aplicativo de e-mail; a Normandy não recebe confirmação do envio.');
    } catch {
      setEmailUnavailable(true);
      setStatus('Não foi possível abrir um aplicativo de e-mail. Copie o contato e envie a denúncia manualmente.');
    }
  }

  async function copyContact() {
    try {
      if (isTauri()) await writeText(PRIVACY_CONTACT);
      else await navigator.clipboard.writeText(PRIVACY_CONTACT);
      setEmailUnavailable(false);
      setStatus('Contato copiado. A Normandy não enviou a denúncia.');
    } catch {
      setStatus('Não foi possível acessar a área de transferência. Selecione e copie o endereço exibido.');
    }
  }

  return (
    <dialog
      ref={dialogRef}
      className="report-dialog"
      aria-labelledby="report-dialog-title"
      aria-describedby="report-dialog-description"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); onClose(); } }}
      onClick={(event) => { if (event.target === event.currentTarget) onClose(); }}
    >
      <div className="report-dialog__content">
        <header className="report-dialog__header">
          <div><span className="eyebrow">FEEDBACK DE CONTEÚDO</span><h2 id="report-dialog-title">Denunciar resposta de IA</h2></div>
          <button type="button" className="icon-button" onClick={onClose} aria-label="Fechar denúncia">×</button>
        </header>
        {import.meta.env.DEV && visualTestMode && <p className="report-dialog__test-notice" role="note">TESTE VISUAL — mensagem fictícia, sem sessão nem envio real ao OpenCode.</p>}
        <p id="report-dialog-description" className="report-dialog__intro">
          Seu relato será encaminhado ao desenvolvedor CypherSoft somente se você revisar e enviar o e-mail. A Normandy apenas solicita a abertura de um rascunho e não consegue confirmar o envio.
        </p>
        <form onSubmit={openEmailDraft}>
          <label htmlFor="report-description">Descreva o problema</label>
          <textarea
            ref={descriptionRef}
            id="report-description"
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            maxLength={1500}
            rows={4}
            required
            aria-describedby="report-description-help"
          />
          <small id="report-description-help" className="report-dialog__hint">Não inclua senhas, tokens, arquivos ou dados pessoais de terceiros.</small>
          <label className="report-dialog__consent">
            <input type="checkbox" checked={includeExcerpt} onChange={(event) => { setIncludeExcerpt(event.target.checked); if (!event.target.checked) setExcerpt(''); }} />
            <span>Autorizo incluir um trecho da resposta de IA no e-mail.</span>
          </label>
          {includeExcerpt && <div className="report-dialog__excerpt">
            <label htmlFor="report-excerpt">Trecho autorizado (cole manualmente; nada é preenchido automaticamente)</label>
            <textarea id="report-excerpt" value={excerpt} onChange={(event) => setExcerpt(event.target.value)} maxLength={600} rows={3} />
          </div>}
          <div className="report-dialog__contact"><span>Contato do desenvolvedor</span><strong>{PRIVACY_CONTACT}</strong></div>
          <div className="report-dialog__actions">
            <button type="button" className="secondary-button" onClick={copyContact}>Copiar contato</button>
            <button type="button" className="secondary-button" onClick={onClose}>Cancelar</button>
            <button type="submit" className="primary-button">Abrir e-mail</button>
          </div>
        </form>
        {status && <p className={emailUnavailable ? 'report-dialog__status report-dialog__status--error' : 'report-dialog__status'} role={emailUnavailable ? 'alert' : 'status'}>{status}</p>}
      </div>
    </dialog>
  );
}
