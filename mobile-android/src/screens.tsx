import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { MobileCatalogProjectGroup, MobileCatalogTarget, MobileChatMessage, MobileContext, MobileModelOption, MobileModelSelection } from './bridge';

interface ProjectsScreenProps {
  projects: MobileCatalogProjectGroup[];
  selectedKey: string;
  busy: boolean;
  onOpenWorktree: (target: MobileCatalogTarget) => void;
}

export function ProjectsScreen({ projects, selectedKey, busy, onOpenWorktree }: ProjectsScreenProps) {
  return <section className="panel inbox-panel" aria-labelledby="projects-title">
    <div className="section-heading">
      <div><p className="eyebrow">CATÁLOGO DESKTOP</p><h2 id="projects-title">Projetos</h2></div>
      <span className="count-badge">{projects.reduce((count, project) => count + project.worktrees.length, 0)} worktrees · {projects.reduce((count, project) => count + project.worktrees.reduce((sum, worktree) => sum + worktree.conversations.length, 0), 0)} conversas</span>
    </div>
    {projects.length === 0
      ? <p className="empty-state">O perfil Desktop conectado não publicou projetos/worktrees disponíveis.</p>
      : projects.map((project) => <details className="project-group" key={project.projectId}>
        <summary className="project-heading"><span>{project.label}</span><span className="project-count">{project.worktrees.length}</span></summary>
        <div className="worktree-group">
          {project.worktrees.map((worktree) => {
            const target = worktree.selectionTarget ?? worktree.conversations[0];
            if (!target) return null;
            const key = JSON.stringify([target.projectId, target.worktreeId, target.sessionId]);
            return <button
              className={`conversation ${selectedKey === key ? 'conversation--active' : ''}`}
              type="button"
              disabled={busy}
              aria-label={`Abrir ${project.label}, worktree ${worktree.label}`}
              aria-current={selectedKey === key ? 'true' : undefined}
              key={`${project.projectId}:${worktree.worktreeId}`}
              onClick={() => onOpenWorktree(target)}>
              <span className="project-worktree-leading" aria-hidden="true">◇</span>
              <span className="conversation-copy">
                <span className="conversation-title">{worktree.label}</span>
                <span className="conversation-meta">{worktree.conversations.length} conversa{worktree.conversations.length === 1 ? '' : 's'} · {project.label}</span>
              </span>
              <span className="project-count">{worktree.conversations.length}</span>
            </button>;
          })}
        </div>
      </details>)}
  </section>;
}

interface ConversationListScreenProps {
  projectLabel: string;
  worktreeLabel: string;
  conversations: MobileCatalogTarget[];
  modelOptions: MobileModelOption[];
  selectedModel: MobileModelSelection | null;
  modelSelectionIsManual: boolean;
  selectedKey: string;
  busy: boolean;
  creating: boolean;
  deletingKey: string | null;
  error: string | null;
  status: string | null;
  onBack: () => void;
  onModelChange: (model: MobileModelSelection | null) => void;
  onCreateConversation: (title: string) => void;
  onDeleteConversation: (target: MobileCatalogTarget) => Promise<boolean>;
  onSelectConversation: (target: MobileCatalogTarget, model: MobileModelSelection | null, isManual: boolean) => void;
}

export function ConversationListScreen({
  projectLabel, worktreeLabel, conversations, modelOptions, selectedModel, modelSelectionIsManual, selectedKey, busy, creating, deletingKey, error, status,
  onBack, onModelChange, onCreateConversation, onDeleteConversation, onSelectConversation,
}: ConversationListScreenProps) {
  const [search, setSearch] = useState('');
  const [createOpen, setCreateOpen] = useState(false);
  const [createTitle, setCreateTitle] = useState('Nova conversa');
  const [menuSessionKey, setMenuSessionKey] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MobileCatalogTarget | null>(null);
  const activeModel = modelOptions.find((option) => option.providerId === selectedModel?.providerId && option.modelId === selectedModel.modelId);
  const filtered = conversations.filter((conversation) =>
    `${conversation.sessionTitle ?? ''} ${conversation.modelLabel ?? ''}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()));

  return <section className="panel conversation-list-screen" aria-labelledby="conversation-list-title">
    <div className="screen-title-row">
      <button className="screen-back" type="button" aria-label="Voltar para projetos" onClick={onBack}>‹</button>
      <div className="screen-title-copy"><p className="eyebrow">PROJETO / WORKTREE</p><h2 id="conversation-list-title">{projectLabel}</h2><p className="muted">{worktreeLabel}</p></div>
    </div>
    <div className="worktree-summary"><span className="project-worktree-leading" aria-hidden="true">◇</span><span><strong>{projectLabel}</strong><small>Worktree: {worktreeLabel}</small></span></div>
    <div className="mobile-model-picker">
      <label>{modelSelectionIsManual ? 'Modelo selecionado manualmente' : 'Padrão para novas conversas'}
        <select value={activeModel ? `${activeModel.providerId}/${activeModel.modelId}` : ''} disabled={busy || modelOptions.length === 0}
          onChange={(event) => {
            const option = modelOptions.find((item) => `${item.providerId}/${item.modelId}` === event.target.value);
            onModelChange(option ? { providerId: option.providerId, modelId: option.modelId, variant: null } : null);
          }}>
          <option value="">Selecione um modelo conectado</option>
          {modelOptions.map((option) => <option key={`${option.providerId}/${option.modelId}`} value={`${option.providerId}/${option.modelId}`}>
            {option.providerLabel} · {option.modelLabel}
          </option>)}
        </select>
      </label>
      <label>Variant
        <select value={selectedModel?.variant ?? ''} disabled={busy || !activeModel || activeModel.variants.length === 0}
          onChange={(event) => onModelChange(selectedModel ? { ...selectedModel, variant: event.target.value || null } : null)}>
          <option value="">Padrão</option>
          {activeModel?.variants.map((variant) => <option key={variant} value={variant}>{variant}</option>)}
        </select>
      </label>
    </div>
    <label className="search-field"><span aria-hidden="true">⌕</span><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar conversas reais do OpenCode…" aria-label="Buscar conversas" /></label>
    <div className="conversation-list-toolbar">
      <p className="list-caption">{filtered.length} conversa{filtered.length === 1 ? '' : 's'} retornada{filtered.length === 1 ? '' : 's'} pelo OpenCode</p>
      <button className="new-conversation-button" type="button" aria-label="Criar nova conversa OpenCode" disabled={busy || creating || !activeModel || !selectedModel}
        title={activeModel && selectedModel ? 'Criar conversa no OpenCode' : 'Selecione um modelo conectado para criar uma conversa'} onClick={() => setCreateOpen((open) => !open)}>+</button>
    </div>
    {createOpen && <form className="create-conversation-form" onSubmit={(event) => {
      event.preventDefault();
      if (!createTitle.trim() || !activeModel || !selectedModel || creating) return;
      onCreateConversation(createTitle.trim());
    }}>
      <label htmlFor="new-conversation-title">Título da conversa</label>
      <input id="new-conversation-title" value={createTitle} maxLength={160} onChange={(event) => setCreateTitle(event.target.value)} disabled={creating} />
      <button className="button button--primary" type="submit" disabled={creating || busy || !createTitle.trim() || !activeModel || !selectedModel}>{creating ? 'Criando no OpenCode…' : 'Criar conversa'}</button>
    </form>}
    {error && <p className="chat-error" role="alert">{error}</p>}
    {status && <p className="history-caption" role="status">{status}</p>}
    {filtered.length === 0
      ? <p className="empty-state">{conversations.length === 0 ? 'Não há conversas neste perfil OpenCode para esta worktree.' : 'Nenhuma conversa corresponde à busca.'}</p>
       : <div className="conversation-list">{filtered.map((conversation) => {
         const key = JSON.stringify([conversation.projectId, conversation.worktreeId, conversation.sessionId]);
         return <div className="conversation-list-item" key={key}>
           <button
             className={`conversation conversation-row ${selectedKey === key ? 'conversation--active' : ''}`}
             type="button"
             disabled={busy || deletingKey === key}
             aria-current={selectedKey === key ? 'true' : undefined}
              onClick={() => onSelectConversation(conversation, selectedModel, modelSelectionIsManual)}>
             <span className="chat-avatar" aria-hidden="true">N</span>
             <span className="conversation-copy"><span className="conversation-title">{conversation.sessionTitle}</span><span className="conversation-meta">{conversation.modelLabel ?? 'Modelo não publicado'}</span></span>
             <span className="conversation-chevron" aria-hidden="true">›</span>
           </button>
           <div className="conversation-actions">
             <button className="conversation-menu-trigger" type="button" aria-label={`Menu da conversa ${conversation.sessionTitle}`}
               aria-haspopup="menu" aria-expanded={menuSessionKey === key} disabled={busy || deletingKey === key}
               onClick={() => setMenuSessionKey((current) => current === key ? null : key)}>⋮</button>
             {menuSessionKey === key && <div className="conversation-menu" role="menu">
               <button type="button" role="menuitem" onClick={() => { setMenuSessionKey(null); setDeleteTarget(conversation); }}>Excluir conversa</button>
             </div>}
           </div>
           {deletingKey === key && <span className="conversation-delete-status" role="status">Excluindo…</span>}
         </div>;
       })}</div>}
    {deleteTarget && <div className="confirm-backdrop" role="presentation">
      <section className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="delete-conversation-title" aria-describedby="delete-conversation-description">
        <p className="eyebrow">EXCLUSÃO OPENCODE</p>
        <h2 id="delete-conversation-title">Excluir esta conversa?</h2>
        <p id="delete-conversation-description">“{deleteTarget.sessionTitle}” será removida permanentemente do OpenCode em {projectLabel} · {worktreeLabel}. A exclusão não pode ser desfeita.</p>
        <div className="button-row">
          <button className="button button--quiet" type="button" disabled={deletingKey !== null} onClick={() => setDeleteTarget(null)}>Cancelar</button>
          <button className="button button--danger" type="button" disabled={deletingKey !== null} onClick={async () => {
            const deleted = await onDeleteConversation(deleteTarget);
            if (deleted) setDeleteTarget(null);
          }}>{deletingKey === JSON.stringify([deleteTarget.projectId, deleteTarget.worktreeId, deleteTarget.sessionId]) ? 'Excluindo…' : 'Excluir conversa'}</button>
        </div>
      </section>
    </div>}
  </section>;
}

interface ChatScreenProps {
  context: MobileContext;
  messages: MobileChatMessage[];
  hasMore: boolean;
  loading: boolean;
  sending: boolean;
  error: string | null;
  pendingStatus: string | null;
  unknownSend: boolean;
  sessionExecuting: boolean;
  sessionActivity: boolean | null;
  draft: string;
  pendingRequestId: string | null;
  retryAfterUntil: number | null;
  onBack: () => void;
  onRefresh: () => void;
  onDraftChange: (text: string) => void;
  onSend: (text: string) => Promise<boolean>;
  onRetryPending: () => Promise<void>;
}

function messageTime(createdAt: number | null): string {
  if (createdAt === null) return '';
  const date = new Date(createdAt);
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
}

export function ChatScreen({
  context, messages, hasMore, loading, sending, error, pendingStatus, unknownSend, sessionExecuting, sessionActivity, draft, pendingRequestId, retryAfterUntil,
  onBack, onRefresh, onDraftChange, onSend, onRetryPending,
}: ChatScreenProps) {
  const threadRef = useRef<HTMLDivElement>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const thread = threadRef.current;
    if (thread) thread.scrollTop = thread.scrollHeight;
  }, [messages, loading, pendingStatus]);

  useEffect(() => {
    if (retryAfterUntil === null || retryAfterUntil <= now) return;
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, [retryAfterUntil, now]);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!draft.trim() || sending || unknownSend || sessionExecuting || !context.canSubmit) return;
    if (await onSend(draft)) onDraftChange('');
  };

  const title = context.sessionTitle ?? context.sessionId ?? 'Conversa OpenCode';
  const retryAfterSeconds = retryAfterUntil === null ? 0 : Math.max(0, Math.ceil((retryAfterUntil - now) / 1_000));
  const activityUnconfirmed = !loading && sessionActivity === null;

  return <section className="panel chat-screen" aria-labelledby="chat-title">
    <div className="chat-header">
      <button className="screen-back" type="button" aria-label="Voltar para conversas" onClick={onBack}>‹</button>
      <span className="chat-avatar" aria-hidden="true">N</span>
      <div className="chat-title-copy"><h2 id="chat-title">{title}</h2><p>{context.projectLabel} · {context.worktreeLabel ?? 'Worktree'} · {context.modelLabel ?? 'Modelo não selecionado'}</p></div>
      <button className="icon-action" type="button" disabled={loading || sending} aria-label="Atualizar mensagens" onClick={onRefresh}>↻</button>
    </div>
    <div className="chat-independence">Seleção independente do Desktop</div>
    <div className="chat-thread" ref={threadRef} aria-live="polite" aria-label="Mensagens reais da conversa">
      {hasMore && <p className="history-caption">Exibindo as mensagens mais recentes disponíveis.</p>}
      {loading && messages.length === 0 && <p className="empty-state">Carregando histórico OpenCode…</p>}
      {!loading && messages.length === 0 && <p className="empty-state">Esta conversa ainda não tem mensagens públicas para exibir.</p>}
      {messages.map((message) => <article className={`chat-message chat-message--${message.role}`} key={message.id}>
        {message.role === 'assistant' && <span className="chat-avatar chat-avatar--small" aria-hidden="true">N</span>}
        <div className="chat-bubble"><div className="chat-message-meta"><strong>{message.role === 'user' ? 'Você' : 'Normandy'}</strong><time>{messageTime(message.createdAt)}</time></div><p>{message.text}</p>
          {message.role === 'user' && message.deliveryStatus && <p className={`chat-delivery-status chat-delivery-status--${message.deliveryStatus}`} role="status">
            {message.deliveryStatus === 'executing' ? 'Executando no OpenCode'
              : message.deliveryStatus === 'completed' ? 'Concluído'
                : message.deliveryStatus === 'failed' ? 'Falha no envio'
                  : 'Estado do envio desconhecido'}
            {message.deliveryError ? ` · ${message.deliveryError}` : ''}
          </p>}
        </div>
      </article>)}
      {pendingStatus && <p className="history-caption" role="status">{pendingStatus}</p>}
      {retryAfterSeconds > 0 && <p className="history-caption" role="status">Aguarde {retryAfterSeconds} s antes de tentar novamente. O rascunho foi mantido.</p>}
    </div>
    {error && <p className="chat-error" role="alert">{error}</p>}
    {unknownSend && <p className="chat-blocked" role="status">Estado do envio desconhecido. Esta conversa está bloqueada para evitar duplicação; outras conversas continuam disponíveis.</p>}
    {sessionExecuting && <p className="chat-blocked" role="status">OpenCode está executando nesta conversa. O envio está bloqueado até a conclusão.</p>}
    {activityUnconfirmed && <p className="chat-blocked" role="status">A atividade OpenCode não pôde ser confirmada; o envio nesta conversa está bloqueado para evitar conflito.</p>}
    {!pendingRequestId && !unknownSend && !sessionExecuting && sessionActivity === false && <p className="history-caption" role="status">OpenCode não indica execução ativa nesta conversa.</p>}
    {unknownSend && sessionActivity === null && <p className="chat-blocked" role="status">A atividade OpenCode não pôde ser confirmada.</p>}
    {!context.canSubmit && <p className="chat-blocked" role="status">{context.blockedReason ?? 'Envio indisponível para esta conversa.'}</p>}
    {pendingRequestId && <button className="button button--quiet pending-message-check" type="button" disabled={sending || retryAfterSeconds > 0} onClick={() => void onRetryPending()}>
      {sending ? 'Verificando envio…' : retryAfterSeconds > 0 ? `Aguarde ${retryAfterSeconds} s` : 'Verificar envio pendente'}
    </button>}
    <form className="chat-composer" onSubmit={(event) => void submit(event)}>
      <textarea value={draft} onChange={(event) => onDraftChange(event.target.value)} placeholder="Escreva para a Normandy…" aria-label="Mensagem para a Normandy" maxLength={12 * 1024} disabled={sending || unknownSend || sessionExecuting || activityUnconfirmed || !context.canSubmit || Boolean(pendingRequestId) || retryAfterSeconds > 0} />
      <button className="send-button" type="submit" aria-label="Enviar mensagem" disabled={sending || unknownSend || sessionExecuting || activityUnconfirmed || !context.canSubmit || Boolean(pendingRequestId) || retryAfterSeconds > 0 || !draft.trim()}>{sending ? '…' : '➤'}</button>
    </form>
  </section>;
}
