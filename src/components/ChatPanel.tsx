import { ArrowUp, Bot, Check, Clipboard, FileText, Flag, ImagePlus, LoaderCircle, Paperclip, Square, UserRound, X, ZoomIn } from 'lucide-react';
import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import type { ChatMessage, ConnectionState, SessionExecutionStatus } from '../types';
import avatarUrl from '../../references/normandy-avatar.png';
import { ReportDialog } from './ReportDialog';
import type { Provider, ModelSelection } from '../services/opencode';
import { attachmentAccept, attachmentDisplaySize, attachmentRoleLabel, modelSupportsAttachments, prepareAttachments } from '../services/attachments';
import type { ChatAttachment, ChatAttachmentRole } from '../types';

interface Props {
  messages: ChatMessage[];
  connection: ConnectionState;
  sending: boolean;
  canCancel: boolean;
  error: string | null;
  onSend: (text: string, attachments: ChatAttachment[]) => Promise<boolean>;
  onCancel: () => Promise<void>;
  demoLabel: string | null;
  openReportOnMount: boolean;
  providers: Provider[];
  selectedModel: ModelSelection | null;
  onSelectModel: (model: ModelSelection | null) => void;
  executionLabel: string;
  executionStatus: SessionExecutionStatus;
  freeMode: boolean;
  personalPortraitUrl?: string | null;
}

const connectionLabel: Record<ConnectionState, string> = {
  checking: 'INICIANDO SERVIDOR',
  connected: 'SERVIDOR CONECTADO',
  disconnected: 'SERVIDOR INDISPONÍVEL',
  error: 'ERRO NO SERVIDOR',
  web_preview: 'PRÉVIA WEB',
};

export function ChatPanel({ messages, connection, sending, canCancel, error, onSend, onCancel, demoLabel, openReportOnMount, providers, selectedModel, onSelectModel, executionLabel, executionStatus, freeMode, personalPortraitUrl }: Props) {
  const [draft, setDraft] = useState('');
  const [attachmentMode, setAttachmentMode] = useState<'simple' | 'compare'>('simple');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [currentImage, setCurrentImage] = useState<ChatAttachment | null>(null);
  const [targetImage, setTargetImage] = useState<ChatAttachment | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<ChatAttachment | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [dragTarget, setDragTarget] = useState<ChatAttachmentRole>(null);
  const [reportOpen, setReportOpen] = useState(openReportOnMount);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const simpleFileInputRef = useRef<HTMLInputElement>(null);
  const currentFileInputRef = useRef<HTMLInputElement>(null);
  const targetFileInputRef = useRef<HTMLInputElement>(null);
  const connected = connection === 'connected';
  const selectedProvider = selectedModel ? providers.find((provider) => provider.id === selectedModel.providerID) : undefined;
  const selectedCatalogModel = selectedProvider?.models?.[selectedModel?.modelID ?? ''];
  const selectableModels = providers.filter((provider) => Object.keys(provider.models ?? {}).length > 0);
  const comparisonAttachments = [currentImage, targetImage].filter((item): item is ChatAttachment => item !== null);
  const pendingAttachments = attachmentMode === 'simple' ? attachments : comparisonAttachments;
  const needsImage = pendingAttachments.some((item) => item.mime.startsWith('image/'));
  const modelAttachmentCompatible = modelSupportsAttachments(selectedModel?.providerID, selectedModel?.modelID, providers, needsImage);
  useEffect(() => { scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' }); }, [messages, sending]);
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = draft.trim();
    if ((!text && pendingAttachments.length === 0) || !connected || sending || attachmentBusy) return;
    if (attachmentMode === 'compare' && (!currentImage || !targetImage)) {
      setAttachmentError('Adicione as imagens Atual e Objetivo antes de enviar.');
      return;
    }
    if (pendingAttachments.length > 0 && !modelAttachmentCompatible) {
      setAttachmentError(`Selecione explicitamente um modelo que suporte entrada ${needsImage ? 'de imagem' : 'de texto'}. Seu modelo atual não confirma essa capacidade no catálogo; o rascunho foi preservado.`);
      return;
    }
    setAttachmentError(null);
    const success = await onSend(text, pendingAttachments);
    if (success) {
      setDraft('');
      setAttachments([]);
      setCurrentImage(null);
      setTargetImage(null);
    }
  }

  async function addFiles(files: File[], role: ChatAttachmentRole = null) {
    if (files.length === 0) return;
    setAttachmentBusy(true); setAttachmentError(null);
    try {
      const prepared = await prepareAttachments(files.slice(0, role ? 1 : undefined), role);
      if (role === 'current') setCurrentImage(prepared[0] ?? null);
      else if (role === 'target') setTargetImage(prepared[0] ?? null);
      else {
        if (attachments.length + prepared.length > 5) throw new Error('Anexe no máximo 5 arquivos por mensagem.');
        setAttachments((existing) => [...existing, ...prepared]);
      }
    } catch (reason) {
      setAttachmentError(reason instanceof Error ? reason.message : 'Não foi possível validar o anexo.');
    } finally { setAttachmentBusy(false); }
  }

  function onDrop(event: DragEvent<HTMLElement>, role: ChatAttachmentRole = null) {
    event.preventDefault();
    event.stopPropagation();
    setDragTarget(null);
    const files = Array.from(event.dataTransfer.files);
    if (role) {
      void addFiles(files.slice(0, 1), role);
    } else if (attachmentMode === 'compare') {
      const emptySlots: Array<'current' | 'target'> = [
        ...(currentImage ? [] : ['current' as const]),
        ...(targetImage ? [] : ['target' as const]),
      ];
      if (files.length > emptySlots.length) {
        setAttachmentError('Arraste apenas imagens para os cartões Atual e Objetivo vazios.');
        return;
      }
      files.forEach((file, index) => { void addFiles([file], emptySlots[index] ?? null); });
    } else {
      void addFiles(files);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLElement>, role: ChatAttachmentRole = null) {
    const pastedImages = Array.from(event.clipboardData.items)
      .filter((item) => item.kind === 'file' && item.type.startsWith('image/'))
      .map((item) => item.getAsFile())
      .filter((file): file is File => file !== null);
    if (!pastedImages.length) return;
    event.preventDefault();
    if (role) void addFiles(pastedImages.slice(0, 1), role);
    else if (attachmentMode === 'compare') {
      const nextRole = !currentImage ? 'current' : !targetImage ? 'target' : null;
      if (nextRole) void addFiles(pastedImages.slice(0, 1), nextRole);
      else setAttachmentError('Os dois cartões já têm imagens. Foque um cartão para substituí-la ou remova uma imagem.');
    } else void addFiles(pastedImages);
  }

  function removeAttachment(id: string) { setAttachments((items) => items.filter((item) => item.id !== id)); }

  function renderAttachmentCard(attachment: ChatAttachment) {
    const roleLabel = attachmentRoleLabel(attachment.role);
    return <article className="attachment-card" key={attachment.id}>
      {attachment.mime.startsWith('image/') && <button type="button" className="attachment-card__preview" onClick={() => setPreviewAttachment(attachment)} aria-label={`Ampliar ${attachment.filename}`}><img src={attachment.dataUrl} alt={attachment.filename} /><ZoomIn size={14} /></button>}
      <div className="attachment-card__info">{roleLabel && <strong>{roleLabel}</strong>}<span title={attachment.filename}>{attachment.filename}</span><small>{attachmentDisplaySize(attachment.size)}</small></div>
      <button type="button" className="attachment-card__remove" onClick={() => attachment.role === 'current' ? setCurrentImage(null) : attachment.role === 'target' ? setTargetImage(null) : removeAttachment(attachment.id)} aria-label={`Remover ${attachment.filename}`}><X size={14} /></button>
    </article>;
  }

  async function copyReport(message: ChatMessage) {
    try {
      await writeText(message.text);
      setCopiedMessageId(message.id);
      setCopyError(null);
      window.setTimeout(() => setCopiedMessageId((current) => current === message.id ? null : current), 1800);
    } catch {
      setCopyError('Não foi possível copiar o relatório completo.');
    }
  }

  return (
    <section className="panel chat" aria-label="Conversa com Normandy" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragTarget(attachmentMode === 'compare' ? (!currentImage ? 'current' : 'target') : null); } }} onDragLeave={(event) => { if (event.currentTarget === event.target) setDragTarget(null); }} onDrop={(event) => onDrop(event)}>
      <div className="panel-heading chat__heading"><div><span className="eyebrow">ESPAÇO DE TRABALHO</span><h2>Conversa</h2></div><span className={`chat__connection chat__connection--${connection}`}><i /> {sending || ['completed', 'failed', 'cancelled', 'reconnecting'].includes(executionStatus) ? executionLabel : connectionLabel[connection]}</span></div>
      {freeMode && <div className="free-mode-notice"><strong>Modo Conversa livre isolada</strong><span>Instância, sessões, instruções e autenticação próprias. Ferramentas de programação bloqueadas.</span></div>}
      {demoLabel && <div className="visual-demo-banner" role="note">{demoLabel}</div>}
      <div className="chat__messages" ref={scrollRef}>
        {messages.length === 0 && <div className="chat-empty"><div className="chat-empty__icon"><Bot size={22} /></div><h3>Olá, sou a Normandy.</h3><p>{freeMode ? 'Converse sem selecionar um projeto. Conecte um provedor pessoal para começar.' : 'Conecte ao OpenCode e escolha um projeto para começar uma conversa real com seu agente.'}</p><span className="muted-label">Nenhuma mensagem nesta sessão</span></div>}
        {messages.map((message) => <article className={`message message--${message.role}`} key={message.id}>
          <div className="message__avatar">{message.role === 'assistant' ? <img src={freeMode && personalPortraitUrl ? personalPortraitUrl : avatarUrl} alt="" /> : <UserRound size={17} />}</div>
          <div className="message__body"><div className="message__meta"><strong>{message.role === 'assistant' ? 'Normandy' : 'Você'}</strong><time>{message.time}</time>{message.role === 'assistant' && !message.streaming && <><button type="button" className="report-message-button" onClick={() => void copyReport(message)} aria-label={copiedMessageId === message.id ? 'Relatório copiado' : 'Copiar relatório completo'} title={copiedMessageId === message.id ? 'Relatório copiado' : 'Copiar relatório completo'}>{copiedMessageId === message.id ? <Check size={13} /> : <Clipboard size={13} />}</button><button type="button" className="report-message-button" onClick={() => setReportOpen(true)} aria-label="Denunciar esta resposta da IA" title="Denunciar resposta da IA"><Flag size={13} /></button></>}</div><div className="message__markdown"><ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>{message.streaming && <span className="message__stream-caret" aria-label="Resposta parcial" />}</div>{message.attachments && message.attachments.length > 0 && <div className="message-attachments">{message.attachments.map((attachment) => <div className="message-attachment" key={attachment.id}>{attachment.dataUrl && attachment.mime.startsWith('image/') ? <button type="button" className="message-attachment__image" onClick={() => setPreviewAttachment(attachment)} aria-label={`Ampliar ${attachment.filename}`}><img src={attachment.dataUrl} alt={attachment.filename} /></button> : <FileText size={15} />}<span>{attachmentRoleLabel(attachment.role) ?? attachment.filename}</span></div>)}</div>}</div>
        </article>)}
        {sending && messages.every((message) => !message.streaming) && <div className="typing"><LoaderCircle size={15} className="spin" /> {executionLabel}</div>}
      </div>
      {(error || copyError) && <div className="inline-error" role="alert">{error ?? copyError}</div>}
      <div className="attachment-composer" aria-label="Anexos da mensagem">
        <div className="attachment-composer__modes" role="group" aria-label="Modo de anexos">
          <button type="button" className={attachmentMode === 'simple' ? 'attachment-mode attachment-mode--active' : 'attachment-mode'} aria-pressed={attachmentMode === 'simple'} disabled={sending || attachmentBusy} onClick={() => { setAttachmentMode('simple'); setAttachmentError(null); simpleFileInputRef.current?.click(); }}><Paperclip size={13} /> Anexo simples</button>
          <button type="button" className={attachmentMode === 'compare' ? 'attachment-mode attachment-mode--active' : 'attachment-mode'} aria-pressed={attachmentMode === 'compare'} onClick={() => { setAttachmentMode('compare'); setAttachmentError(null); }}><ImagePlus size={13} /> Comparar visual</button>
        </div>
        {attachmentMode === 'simple' ? <>
          <input ref={simpleFileInputRef} className="attachment-file-input" type="file" accept={attachmentAccept()} multiple aria-label="Selecionar anexos" onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} />
          {attachments.length > 0 && <div className="attachment-list">{attachments.map(renderAttachmentCard)}</div>}
        </> : <div className="comparison-cards">
          {([{ role: 'current' as const, title: 'ATUAL', subtitle: 'Como está hoje', value: currentImage, input: currentFileInputRef }, { role: 'target' as const, title: 'OBJETIVO', subtitle: 'Como quero que fique', value: targetImage, input: targetFileInputRef }]).map((card) => <div key={card.role} className={`comparison-card${dragTarget === card.role ? ' comparison-card--dragging' : ''}`} tabIndex={0} onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setDragTarget(card.role); }} onDragLeave={() => setDragTarget(null)} onDrop={(event) => onDrop(event, card.role)} onPaste={(event) => onPaste(event, card.role)}>
            <input ref={card.input} className="attachment-file-input" type="file" accept="image/png,image/jpeg,image/webp" aria-label={`Selecionar imagem ${card.title}`} onChange={(event) => { void addFiles(Array.from(event.target.files ?? []).slice(0, 1), card.role); event.currentTarget.value = ''; }} />
            <div className="comparison-card__heading"><strong>{card.title}</strong><span>{card.subtitle}</span></div>
            {card.value ? <div className="comparison-card__selected">{renderAttachmentCard(card.value)}<button type="button" className="secondary-button" onClick={() => card.input.current?.click()} disabled={sending}>Substituir</button></div> : <button type="button" className="comparison-card__dropzone" onClick={() => card.input.current?.click()} disabled={sending || attachmentBusy}><ImagePlus size={20} /><strong>{dragTarget === card.role ? 'Solte a imagem aqui' : attachmentBusy ? 'Validando imagem…' : 'Selecionar ou soltar imagem'}</strong><small>PNG, JPEG ou WebP · até 5 MiB</small><small>Também é possível colar uma captura quando este cartão estiver focado</small></button>}
          </div>)}
        </div>}
        {attachmentError && <p className="inline-error" role="alert">{attachmentError}</p>}
        {pendingAttachments.length > 0 && !modelAttachmentCompatible && <p className="provider-settings__notice" role="status">Selecione explicitamente um modelo cujo catálogo confirme suporte a {needsImage ? 'imagens' : 'texto'} para enviar estes anexos. A Normandy não trocará de modelo automaticamente.</p>}
      </div>
      <div className="model-picker"><label htmlFor="model-select">MODELO DA CONVERSA</label><select id="model-select" value={selectedModel ? `${selectedModel.providerID}/${selectedModel.modelID}` : ''} onChange={(event) => { const [providerID, ...modelParts] = event.target.value.split('/'); const modelID = modelParts.join('/'); onSelectModel(providerID && modelID ? { providerID, modelID } : null); }}><option value="">{freeMode ? 'Selecione um modelo pessoal configurado' : 'Padrão OpenCode'}</option>{selectedModel && !selectedCatalogModel && <option value={`${selectedModel.providerID}/${selectedModel.modelID}`}>Indisponível: {selectedModel.providerID}/{selectedModel.modelID}</option>}{selectableModels.map((provider) => <optgroup key={provider.id} label={`${provider.name ?? provider.id} · ${provider.id}`}>{Object.values(provider.models ?? {}).map((model) => <option key={`${provider.id}/${model.id}`} value={`${provider.id}/${model.id}`}>{model.name ?? model.id} · ${provider.id}</option>)}</optgroup>)}</select>{selectedModel && (() => { const variants = Object.keys(selectedCatalogModel?.variants ?? {}); return variants.length ? <select aria-label="Variante do modelo" value={selectedModel.variant ?? ''} onChange={(event) => onSelectModel({ ...selectedModel, variant: event.target.value || undefined })}><option value="">Variante padrão</option>{variants.map((variant) => <option key={variant} value={variant}>{variant}</option>)}</select> : null; })()}</div>
      {freeMode && selectableModels.length === 0 && <p className="provider-settings__notice" role="status">O perfil pessoal não retornou modelos configurados. Verifique autenticação e configuração do provedor pessoal nas Configurações; o catálogo dos projetos não é usado aqui.</p>}
      {selectedModel && !selectedCatalogModel && <p className="provider-settings__notice" role="status">O modelo {selectedModel.providerID}/{selectedModel.modelID} não está configurado no perfil {freeMode ? 'pessoal' : 'ativo'}. Escolha um modelo listado neste catálogo; ele não será substituído automaticamente.</p>}
      <form className="composer" onSubmit={submit}>
        <textarea value={draft} onChange={(event) => setDraft(event.target.value)} onPaste={onPaste} placeholder={connected ? 'Escreva para Normandy…' : freeMode ? 'Conecte um provedor pessoal para enviar mensagens' : 'Conecte ao OpenCode para enviar mensagens'} disabled={!connected || sending} rows={2} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} aria-label="Mensagem" />
        <div className="composer__footer"><span>{sending ? executionLabel : freeMode && !selectedModel ? 'Selecione um modelo pessoal' : freeMode && !selectedCatalogModel ? 'Modelo não configurado no perfil pessoal' : connected ? 'Ctrl + Enter para enviar' : freeMode ? 'Aguardando conexão pessoal' : 'Aguardando conexão local'}</span>{canCancel ? <button className="cancel-button" type="button" onClick={() => void onCancel()} aria-label="Cancelar execução" title="Cancelar execução"><Square size={14} /></button> : <button className="send-button" type="submit" disabled={!connected || (freeMode && (!selectedModel || !selectedCatalogModel)) || (!draft.trim() && pendingAttachments.length === 0) || sending || attachmentBusy || (attachmentMode === 'compare' && (!currentImage || !targetImage)) || (pendingAttachments.length > 0 && !modelAttachmentCompatible)} aria-label="Enviar mensagem"><ArrowUp size={19} /></button>}</div>
      </form>
      {previewAttachment && <div className="attachment-lightbox" role="dialog" aria-modal="true" aria-label={`Visualização de ${previewAttachment.filename}`} onClick={() => setPreviewAttachment(null)}><button type="button" className="icon-button" onClick={() => setPreviewAttachment(null)} aria-label="Fechar visualização"><X size={17} /></button><img src={previewAttachment.dataUrl} alt={previewAttachment.filename} /><span>{attachmentRoleLabel(previewAttachment.role) ?? previewAttachment.filename}</span></div>}
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} visualTestMode={demoLabel !== null} />}
    </section>
  );
}
