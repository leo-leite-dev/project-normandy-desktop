import { ArrowDown, ArrowUp, Bot, BrainCircuit, Check, ChevronDown, ChevronLeft, ChevronRight, Clipboard, Clock3, Eye, FileText, Flag, ImagePlus, LoaderCircle, Palette, Paperclip, Plus, RotateCcw, Square, Terminal, UserRound, X, ZoomIn } from 'lucide-react';
import { lazy, memo, Suspense, useContext, useEffect, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type FormEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { writeText } from '@tauri-apps/plugin-clipboard-manager';
import { isTauri } from '@tauri-apps/api/core';
import type { ChatMessage, ChatWorkMode, ConnectionState, OpenCodeSession, ProjectVisualAnalysis, ProjectVisualCodeAssociations, RejectedReferenceMap, SessionActivity, SessionExecutionStatus } from '../types';
import avatarUrl from '../../references/normandy-avatar.png';
import { ReportDialog } from './ReportDialog';
import { openCode, type Provider, type ModelSelection } from '../services/opencode';
import { MAX_ATTACHMENT_COUNT, MAX_ATTACHMENT_TOTAL_BYTES, MAX_IMAGE_BYTES, MAX_BINARY_ATTACHMENT_BYTES, MAX_REFERENCE_LABEL_LENGTH, attachmentAccept, attachmentDisplaySize, attachmentRoleLabel, attachmentUsageLabel, inferAttachmentMime, modelSupportsAttachmentMime, modelSupportsAttachments, modelSupportsTextOutput, prepareAttachments } from '../services/attachments';
import { projectAssetAttachmentLimit } from '../services/asset-files';
import { PROJECT_ASSET_PATH_USE_EVENT, PROJECT_ASSET_REUSE_EVENT, projectAssetScopeKey, projectAssets, queueProjectAssetForReuse } from '../services/project-assets';
import { normalizedDirectory, projectAssetDirectoryFor, projectEnvironment, rememberProjectAssetDirectory, subscribeProjectAssetDirectory } from '../services/project-environment';
import type { ChatAttachment, ChatAttachmentRole, ChatVisualAssetIntent } from '../types';
import { CONTINUATION_PROMPT } from '../services/opencode-events';
import { visualTargetRouteError } from '../services/visual-preview';
import { ModelPicker } from './ModelPicker';
import { parseOpenCodeQuestions } from '../services/opencode-question';
import type { OpenCodeFormAnswer, OpenCodePendingForm } from '../services/opencode-forms';
import { ChatQuestionForm } from './ChatQuestionForm';
import { ExecutionPresentationContext, WorkspaceSectionContext } from './WorkspaceSectionContext';
import { workspaceContextKey, workspaceStateStore, type WorkspaceContext } from '../services/workspace-state';
import { taskCoordinator } from '../services/task-coordinator';

const MIN_DRAFT_HEIGHT = 52;
const LazyModel3DWorkspace = lazy(() => import('./Model3DWorkspace').then((module) => ({ default: module.Model3DWorkspace })));
const LazyProjectAssetsSection = lazy(() => import('./ProjectAssetsSection').then((module) => ({ default: module.ProjectAssetsSection })));
const markdownRemarkPlugins = [remarkGfm];

const MessageMarkdown = memo(function MessageMarkdown({ text }: { text: string }) {
  return <ReactMarkdown remarkPlugins={markdownRemarkPlugins}>{text}</ReactMarkdown>;
});

function maxDraftHeight() {
  return Math.max(MIN_DRAFT_HEIGHT, Math.min(480, Math.floor(window.innerHeight * 0.45)));
}

function visualAnalysisFailureMessage(reason: unknown): string {
  if (reason instanceof Error && reason.message.trim()) return reason.message;
  if (typeof reason === 'string' && reason.trim()) return reason.trim();
  return 'Não foi possível interpretar as imagens com o provedor e modelo selecionados.';
}

function associationRevisionKey(record: ProjectVisualCodeAssociations): string {
  return `${record.schemaVersion}/${record.projectId}/${record.worktreeId}/${record.sessionId}/${record.analysisId}/${record.renderedPage?.route ?? ''}/${record.index.files
    .map((file) => `${file.relativePath}:${file.sha256}`)
    .sort()
    .join('|')}`;
}

function associationStatusLabel(status: ProjectVisualCodeAssociations['regions'][number]['status']): string {
  switch (status) {
    case 'matched': return 'Correspondência provável';
    case 'ambiguous': return 'Ambígua';
    case 'unmapped': return 'Sem correspondência';
    case 'unsupported': return 'Não suportada';
  }
}

function associationConfidenceLabel(confidence: 'high' | 'medium' | 'low'): string {
  return confidence === 'high' ? 'Alta · heurística' : confidence === 'medium' ? 'Média · heurística' : 'Baixa · heurística';
}

function renderedAssociationStatusLabel(status: NonNullable<ProjectVisualCodeAssociations['regions'][number]['renderedStatus']>): string {
  switch (status) {
    case 'confirmed': return 'Confirmada no DOM';
    case 'probable': return 'Provável no DOM';
    case 'ambiguous': return 'Ambígua no DOM';
    case 'unmapped': return 'Sem elemento no DOM';
    case 'unsupported': return 'DOM não suportado';
  }
}

function attachmentFailureMessage(reason: unknown): string {
  const message = reason instanceof Error
    ? reason.message
    : typeof reason === 'string'
      ? reason
      : reason !== null && typeof reason === 'object' && typeof (reason as { message?: unknown }).message === 'string'
        ? (reason as { message: string }).message
        : '';
  const safeMessage = message.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 500);
  return safeMessage || 'A validação do anexo falhou sem fornecer um diagnóstico. Confira o formato e o tamanho do arquivo.';
}

function reorderItem<T>(items: readonly T[], index: number, direction: -1 | 1): T[] {
  const target = index + direction;
  if (index < 0 || target < 0 || index >= items.length || target >= items.length) return [...items];
  const reordered = [...items];
  [reordered[index], reordered[target]] = [reordered[target]!, reordered[index]!];
  return reordered;
}

interface Props {
  messages: ChatMessage[];
  connection: ConnectionState;
  sending: boolean;
  canCancel: boolean;
  error: string | null;
  onSend: (text: string, attachments: ChatAttachment[], onSubmitted?: () => void, workMode?: ChatWorkMode, visualAnalysis?: ProjectVisualAnalysis | null, visualTargetRoute?: string) => Promise<boolean>;
  onCancel: () => Promise<void>;
  demoLabel: string | null;
  openReportOnMount: boolean;
  providers: Provider[];
  connectedProviders?: string[];
  selectedModel: ModelSelection | null;
  onSelectModel: (model: ModelSelection | null) => void;
  executionLabel: string;
  executionStatus: SessionExecutionStatus;
  freeMode: boolean;
  personalPortraitUrl?: string | null;
  canPrepareContinuation: boolean;
  onPrepareContinuation: () => Promise<boolean>;
  assetDirectory?: string;
  draftPrefill?: string | null;
  onDraftPrefillConsumed?: () => void;
  draftScopeKey?: string;
  draftStoreSessionKey?: string;
  draftValue?: string;
  onDraftChange?: (draft: string) => void;
  currentActivity?: SessionActivity | null;
  pendingQuestionForms?: OpenCodePendingForm[];
  questionFormsEnabled?: boolean;
  questionFormsConnected?: boolean;
  onReplyToQuestionForm?: (form: OpenCodePendingForm, answer: OpenCodeFormAnswer) => Promise<void>;
  onCancelQuestionForm?: (form: OpenCodePendingForm) => Promise<void>;
  workMode?: ChatWorkMode;
  onWorkModeChange?: (mode: ChatWorkMode) => void;
  activeSessionId?: string | null;
  onAnalyzeVisual?: (attachments: ChatAttachment[], sourceKind: 'attachments' | 'screenshot', analysisId: string, model: ModelSelection | null) => Promise<ProjectVisualAnalysis>;
  onLoadVisualAnalyses?: () => Promise<ProjectVisualAnalysis[]>;
  externalVisualAnalysis?: { analysis: ProjectVisualAnalysis; attachments: ChatAttachment[] } | null;
  onClearExternalVisualAnalysis?: () => void;
  onDedicatedSessionCreated?: (session: OpenCodeSession, personal: boolean) => void;
  workspaceContextOverride?: WorkspaceContext;
  compact?: boolean;
  onOpenLogs?: () => void;
  logsRefreshedAt?: number | null;
}

const connectionLabel: Record<ConnectionState, string> = {
  checking: 'INICIANDO SERVIDOR',
  connected: 'SERVIDOR CONECTADO',
  disconnected: 'SERVIDOR INDISPONÍVEL',
  error: 'ERRO NO SERVIDOR',
  web_preview: 'PRÉVIA WEB',
};

interface VisualModePortalProps {
  open: boolean;
  title: string;
  hint: string;
  onClose: () => void;
  onApply?: () => void;
  children: ReactNode;
}

function VisualModePortal({ open, title, hint, onClose, onApply, children }: VisualModePortalProps) {
  if (!open) return <>{children}</>;
  return createPortal(<div className="chat-visual-backdrop" role="presentation" onMouseDown={(event) => {
    if (event.target === event.currentTarget) onClose();
  }} onKeyDown={(event) => {
    if (event.key === 'Escape') { event.preventDefault(); onClose(); }
  }}>
    <section className="chat-visual-modal" role="dialog" aria-modal="true" aria-label={title}>
      <header className="chat-visual-modal__header">
        <div><strong>{title}</strong><small>{hint}</small></div>
        <button type="button" className="icon-button" autoFocus aria-label={`Fechar ${title}`} onClick={onClose}><X size={17} /></button>
      </header>
      <div className="chat-visual-modal__body">{children}</div>
      {title === 'Mudar visual' && onApply && <footer className="chat-visual-modal__actions"><button type="button" className="primary-button" onClick={onApply}>Aplicar</button></footer>}
    </section>
  </div>, document.body);
}

function ChatPanelActive({ messages, connection, sending: appSending, canCancel: appCanCancel, error: appError, onSend, onCancel, demoLabel, openReportOnMount, providers, connectedProviders: _connectedProviders = [], selectedModel, onSelectModel, executionLabel, executionStatus: appExecutionStatus, freeMode, personalPortraitUrl, canPrepareContinuation, onPrepareContinuation, draftPrefill, onDraftPrefillConsumed, draftScopeKey = 'legacy', draftStoreSessionKey, draftValue, onDraftChange, assetDirectory = '', currentActivity = null, pendingQuestionForms = [], questionFormsEnabled = false, questionFormsConnected = false, onReplyToQuestionForm, onCancelQuestionForm, workMode = 'general', onWorkModeChange, activeSessionId = null, onAnalyzeVisual, onLoadVisualAnalyses, externalVisualAnalysis = null, onClearExternalVisualAnalysis, onDedicatedSessionCreated: _onDedicatedSessionCreated, workspaceContextOverride, compact = false, onOpenLogs, logsRefreshedAt = null }: Props) {
  const workspaceSection = useContext(WorkspaceSectionContext);
  const implicitWorkspace = workspaceContextOverride ?? workspaceSection?.workspaceContext ?? workspaceStateStore.resolveContext(freeMode
    ? { instance: 'personal', projectId: null, worktreeId: null, directory: '' }
    : { instance: 'project', projectId: null, worktreeId: null, directory: assetDirectory });
  const visualCodeProjectId = implicitWorkspace.projectId;
  const visualCodeWorktreeId = implicitWorkspace.worktreeId;
  const implicitDraftScope = draftScopeKey === 'legacy'
    ? JSON.stringify([workspaceContextKey(implicitWorkspace), activeSessionId ?? '__draft__'])
    : draftScopeKey;
  const draftStoreSessionId = draftStoreSessionKey ?? activeSessionId ?? '__draft__';
  const visibleSessionState = workspaceStateStore.getForSession(implicitWorkspace, activeSessionId).sessionStates[activeSessionId ?? '__draft__'];
  const executionPresentation = useContext(ExecutionPresentationContext);
  const activeOperation = taskCoordinator.getActiveFor(implicitWorkspace);
  const operationBelongsHere = Boolean(activeOperation
    && (!activeSessionId || !activeOperation.sessionId || activeOperation.sessionId === activeSessionId));
  const activeOperations = taskCoordinator.getActiveOperations();
  const operationElsewhere = Boolean(activeOperation && !operationBelongsHere);
  const otherVisibleOperations = activeOperations.some((operation) => {
    const operationContext: WorkspaceContext = {
      instance: operation.instance,
      projectId: operation.projectId,
      worktreeId: operation.worktreeId,
      directory: operation.directory,
    };
    return workspaceContextKey(operationContext) !== workspaceContextKey(implicitWorkspace)
      || Boolean(activeSessionId && operation.sessionId && operation.sessionId !== activeSessionId);
  });
  const preferSessionState = operationElsewhere || otherVisibleOperations;
  const sending = preferSessionState ? visibleSessionState?.sending ?? false : appSending;
  const canCancel = preferSessionState ? visibleSessionState?.canCancel ?? false : appCanCancel;
  const executionStatus = executionPresentation.status
    ?? (preferSessionState ? visibleSessionState?.executionStatus ?? 'idle' : appExecutionStatus);
  const error = executionPresentation.error
    ?? (preferSessionState ? visibleSessionState?.error ?? null : appError);
  const [draft, setDraft] = useState(() => workspaceStateStore.getForSession(implicitWorkspace, draftStoreSessionKey ?? activeSessionId).sessionStates[draftStoreSessionId]?.draft ?? '');
  const [drawerCollapsed, setDrawerCollapsed] = useState(false);
  const draftScopeRef = useRef(implicitDraftScope);
  const draftScopeInitializedRef = useRef(false);
  const [questionAnswerNotice, setQuestionAnswerNotice] = useState<string | null>(null);
  const [questionCanceling, setQuestionCanceling] = useState(false);
  const draftHeightMin = compact ? 40 : MIN_DRAFT_HEIGHT;
  const [draftHeight, setDraftHeight] = useState(compact ? 40 : 96);
  const [attachmentMode, setAttachmentMode] = useState<'simple' | 'compare'>('simple');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [visualAnalysisAttachments, setVisualAnalysisAttachments] = useState<ChatAttachment[]>([]);
  const [objectiveReferences, setObjectiveReferences] = useState<ChatAttachment[]>([]);
  const [visualTargetRoute, setVisualTargetRoute] = useState('');
  const [visualSupportDismissed, setVisualSupportDismissed] = useState(false);
  const composerSupportRef = useRef<HTMLDivElement>(null);
  const scrollVisualAttachmentAfterApplyRef = useRef(false);
  const [visualTargetRouteErrorMessage, setVisualTargetRouteErrorMessage] = useState<string | null>(null);
  const objectiveReferencesRef = useRef<ChatAttachment[]>([]);
  const [assetScopeDirectory, setAssetScopeDirectory] = useState(() => projectAssetDirectoryFor(assetDirectory) ?? assetDirectory);
  const [assetScopeReady, setAssetScopeReady] = useState(() => !isTauri() || freeMode || !assetDirectory || Boolean(projectAssetDirectoryFor(assetDirectory)));
  const [currentImage, setCurrentImage] = useState<ChatAttachment | null>(null);
  const [targetImage, setTargetImage] = useState<ChatAttachment | null>(null);
  const [previewAttachment, setPreviewAttachment] = useState<ChatAttachment | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [attachmentBusy, setAttachmentBusy] = useState(false);
  const [personalAssetsOpen, setPersonalAssetsOpen] = useState(false);
  const [dragTarget, setDragTarget] = useState<ChatAttachmentRole>(null);
  const [reportOpen, setReportOpen] = useState(openReportOnMount);
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [continuationBusy, setContinuationBusy] = useState(false);
  const [localVisualAnalysis, setLocalVisualAnalysis] = useState<ProjectVisualAnalysis | null>(null);
  const [localVisualAnalysisMode, setLocalVisualAnalysisMode] = useState<ChatWorkMode>(workMode);
  const [visualAnalysisBusy, setVisualAnalysisBusy] = useState(false);
  const [visualAnalysisError, setVisualAnalysisError] = useState<string | null>(null);
  const [visualAnalysisErrorMode, setVisualAnalysisErrorMode] = useState<ChatWorkMode>(workMode);
  const [rejectedReferenceMap, setRejectedReferenceMap] = useState<RejectedReferenceMap | null>(null);
  const [rejectedReferenceMaps, setRejectedReferenceMaps] = useState<RejectedReferenceMap[] | null>(null);
  const [rejectedMapDraft, setRejectedMapDraft] = useState('');
  const [rejectedMapReplayBusy, setRejectedMapReplayBusy] = useState(false);
  const [savedVisualAnalyses, setSavedVisualAnalyses] = useState<ProjectVisualAnalysis[] | null>(null);
  const [visualAnalysisHistoryBusy, setVisualAnalysisHistoryBusy] = useState(false);
  const [visualCodeAssociations, setVisualCodeAssociations] = useState<ProjectVisualCodeAssociations | null>(null);
  const [visualCodeAssociationHistory, setVisualCodeAssociationHistory] = useState<ProjectVisualCodeAssociations[] | null>(null);
  const [visualCodeAssociationsBusy, setVisualCodeAssociationsBusy] = useState(false);
  const [visualDomBusy, setVisualDomBusy] = useState(false);
  const [visualDomRoute, setVisualDomRoute] = useState('/');
  const [visualCodeAssociationHistoryBusy, setVisualCodeAssociationHistoryBusy] = useState(false);
  const [visualCodeAssociationError, setVisualCodeAssociationError] = useState<string | null>(null);
  const [attachmentAnalysisOutcome, setAttachmentAnalysisOutcome] = useState<{ ids: string[]; status: 'analyzed' | 'failed' } | null>(null);
  const visualAnalysisRunRef = useRef(false);
  const [referenceTransferBusyId, setReferenceTransferBusyId] = useState<string | null>(null);
  const visualAnalysisHistoryRequest = useRef(0);
  const visualCodeHistoryRequest = useRef(0);
  const visualCodeContextKey = `${visualCodeProjectId ?? ''}\u0000${visualCodeWorktreeId ?? ''}\u0000${activeSessionId ?? ''}`;
  const visualCodeContextRef = useRef(visualCodeContextKey);
  visualCodeContextRef.current = visualCodeContextKey;
  const [draftBeforeContinuation, setDraftBeforeContinuation] = useState<{ draft: string; attachments: ChatAttachment[]; visualAnalysisAttachments: ChatAttachment[]; currentImage: ChatAttachment | null; targetImage: ChatAttachment | null; objectiveReferences: ChatAttachment[]; mode: 'simple' | 'compare' } | null>(null);
  useEffect(() => { setQuestionAnswerNotice(null); }, [activeSessionId]);
  useLayoutEffect(() => {
    if (!visualSupportDismissed || !scrollVisualAttachmentAfterApplyRef.current) return;
    scrollVisualAttachmentAfterApplyRef.current = false;
    const support = composerSupportRef.current;
    const imageGrid = support?.querySelector<HTMLElement>('.objective-reference__grid');
    if (!support || !imageGrid) return;
    const supportBounds = support.getBoundingClientRect();
    const imageBounds = imageGrid.getBoundingClientRect();
    support.scrollTop = Math.max(0, support.scrollTop + imageBounds.bottom - supportBounds.bottom);
  }, [visualSupportDismissed, objectiveReferences.length]);
  useEffect(() => {
    visualCodeHistoryRequest.current += 1;
    setVisualCodeAssociations(null);
    setVisualCodeAssociationHistory(null);
    setVisualCodeAssociationError(null);
    setVisualCodeAssociationsBusy(false);
    setVisualCodeAssociationHistoryBusy(false);
    setVisualDomBusy(false);
    setVisualDomRoute('/');
  }, [visualCodeProjectId, visualCodeWorktreeId, activeSessionId]);
  useEffect(() => {
    if (!draftScopeInitializedRef.current || draftScopeRef.current !== implicitDraftScope) {
      draftScopeInitializedRef.current = true;
      draftScopeRef.current = implicitDraftScope;
      const storedSession = workspaceStateStore.getForSession(implicitWorkspace, draftStoreSessionKey ?? activeSessionId).sessionStates[draftStoreSessionId];
      const storedDraft = storedSession?.draft ?? '';
      setDraft(draftValue ?? storedDraft);
      if (storedSession) {
        setAttachmentMode(storedSession.composer.attachmentMode);
        setAttachments(storedSession.composer.attachments);
        setVisualAnalysisAttachments(storedSession.composer.visualAnalysisAttachments);
        setCurrentImage(storedSession.composer.currentImage);
        setTargetImage(storedSession.composer.targetImage);
        objectiveReferencesRef.current = storedSession.composer.objectiveReferences;
        setObjectiveReferences(storedSession.composer.objectiveReferences);
        setVisualTargetRoute(storedSession.composer.visualTargetRoute);
      }
    }
  }, [implicitDraftScope, implicitWorkspace, activeSessionId, draftValue, draftStoreSessionId]);
  useEffect(() => {
    workspaceStateStore.patchSession(implicitWorkspace, draftStoreSessionId, {
      draft,
      composer: {
        attachmentMode,
        attachments,
        visualAnalysisAttachments,
        currentImage,
        targetImage,
        objectiveReferences,
        visualTargetRoute,
      },
    });
    onDraftChange?.(draft);
  }, [draft, attachmentMode, attachments, visualAnalysisAttachments, currentImage, targetImage, objectiveReferences, visualTargetRoute]);
  useEffect(() => {
    let active = true;
    if (!isTauri() || freeMode || !assetDirectory) {
      setAssetScopeDirectory(assetDirectory);
      setAssetScopeReady(true);
      return () => { active = false; };
    }
    const cachedRoot = projectAssetDirectoryFor(assetDirectory);
    if (cachedRoot) setAssetScopeDirectory(cachedRoot);
    setAssetScopeReady(Boolean(cachedRoot));
    const unsubscribe = subscribeProjectAssetDirectory((changedDirectory, root) => {
      if (changedDirectory.replaceAll('/', '\\').toLocaleLowerCase() !== assetDirectory.replaceAll('/', '\\').toLocaleLowerCase()) return;
      if (!active) return;
      setAssetScopeDirectory(root);
      setAssetScopeReady(true);
    });
    void projectEnvironment.worktrees(assetDirectory).then((snapshot) => {
      if (!active) return;
      rememberProjectAssetDirectory(assetDirectory, snapshot.repositoryRoot);
      setAssetScopeDirectory(snapshot.repositoryRoot);
      setAssetScopeReady(true);
    }).catch(() => {
      if (!active) return;
      setAssetScopeReady(false);
      setAttachmentError('Não foi possível identificar a raiz Git do projeto. Anexos de imagem serão preservados no rascunho e não serão associados a outro escopo.');
    });
    return () => { active = false; unsubscribe(); };
  }, [assetDirectory, freeMode]);
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickToBottomRef = useRef(true);
  const forceScrollToBottomRef = useRef(false);
  const simpleFileInputRef = useRef<HTMLInputElement>(null);
  const objectiveFileInputRef = useRef<HTMLInputElement>(null);
  const currentFileInputRef = useRef<HTMLInputElement>(null);
  const targetFileInputRef = useRef<HTMLInputElement>(null);
  const draftResizeStart = useRef<{ pointerId: number; clientY: number; height: number } | null>(null);
  const connected = connection === 'connected';
  const activeSimpleAttachments = workMode === 'visual_analysis' ? visualAnalysisAttachments : attachments;
  const selectedProvider = selectedModel ? providers.find((provider) => provider.id === selectedModel.providerID) : undefined;
  const selectedCatalogModel = selectedProvider?.models?.[selectedModel?.modelID ?? ''];
  const selectableModels = providers.filter((provider) => Object.keys(provider.models ?? {}).length > 0);
  const comparisonAttachments = [currentImage, targetImage].filter((item): item is ChatAttachment => item !== null);
  const pendingAttachments = workMode === 'visual'
    ? objectiveReferences
    : workMode === 'visual_analysis' && attachmentMode === 'compare' ? comparisonAttachments : activeSimpleAttachments;
  const externalAnalysisMatchesSession = Boolean(externalVisualAnalysis && externalVisualAnalysis.analysis.sessionId === activeSessionId);
  const activeVisualAnalysis = workMode === 'visual_analysis' && externalAnalysisMatchesSession
    ? externalVisualAnalysis?.analysis ?? null
    : localVisualAnalysisMode === workMode ? localVisualAnalysis : null;
  const activeVisualAnalysisError = visualAnalysisErrorMode === workMode ? visualAnalysisError : null;
  const activeVisualAnalysisModelLabel = activeVisualAnalysis
    ? `${activeVisualAnalysis.providerId ? `${activeVisualAnalysis.providerId}/` : ''}${activeVisualAnalysis.modelId}${activeVisualAnalysis.modelVariant ? ` · ${activeVisualAnalysis.modelVariant}` : ''}`
    : '';
  const analysisSourceAttachments = workMode === 'visual_analysis' && externalAnalysisMatchesSession ? externalVisualAnalysis?.attachments ?? [] : [];
  const outgoingSourceAttachments = [...pendingAttachments, ...analysisSourceAttachments.filter((source) => !pendingAttachments.some((item) => item.id === source.id))];
  const needsImage = outgoingSourceAttachments.some((item) => item.mime.startsWith('image/'));
  const modelAttachmentCompatible = outgoingSourceAttachments.length === 0
    ? modelSupportsAttachments(selectedModel?.providerID, selectedModel?.modelID, providers, false)
    : outgoingSourceAttachments.every((item) => modelSupportsAttachmentMime(selectedModel?.providerID, selectedModel?.modelID, providers, item.mime));
   const operationInProgress = sending || ['preparing', 'checking_session', 'waiting_model', 'running', 'running_tool', 'testing', 'awaiting_authorization', 'awaiting_input', 'processing', 'cancelling', 'reconnecting'].includes(executionStatus);
   useEffect(() => { if (operationInProgress) setDrawerCollapsed(false); }, [operationInProgress]);
  const activeQuestion = !questionFormsEnabled && currentActivity?.tool === 'question' && !currentActivity.formId && ['running', 'waiting'].includes(currentActivity.status) ? currentActivity : null;
  const displayedQuestions = parseOpenCodeQuestions(activeQuestion?.detail);
  const draftHeightMax = compact ? 120 : maxDraftHeight();

  function updateActiveSimpleAttachments(update: (current: ChatAttachment[]) => ChatAttachment[]) {
    if (workMode === 'visual_analysis') setVisualAnalysisAttachments(update);
    else setAttachments(update);
  }

  function clearActiveVisualAnalysis() {
    if (localVisualAnalysisMode !== workMode) return;
    setLocalVisualAnalysis(null);
    setVisualAnalysisError(null);
    setVisualCodeAssociations(null);
    setVisualCodeAssociationError(null);
    setRejectedReferenceMap(null);
    setRejectedMapDraft('');
    setAttachmentAnalysisOutcome(null);
  }

  function updateObjectiveReferenceList(update: (current: ChatAttachment[]) => ChatAttachment[]) {
    const next = update(objectiveReferencesRef.current);
    objectiveReferencesRef.current = next;
    setObjectiveReferences(next);
  }

  function appendObjectiveReferences(incoming: ChatAttachment[]): boolean {
    const current = objectiveReferencesRef.current;
    const known = new Set(current.map((item) => item.assetId ?? item.id));
    const additions = incoming.filter((item) => {
      const key = item.assetId ?? item.id;
      if (known.has(key)) return false;
      known.add(key);
      return true;
    });
    if (!additions.length) return true;
    if (current.length + additions.length > MAX_ATTACHMENT_COUNT) {
      setAttachmentError(`Mudar visual aceita até ${MAX_ATTACHMENT_COUNT} imagens de referência por tarefa. Remova uma imagem antes de adicionar mais.`);
      return false;
    }
    const currentBytes = current.reduce((sum, item) => sum + item.size, 0);
    const addedBytes = additions.reduce((sum, item) => sum + item.size, 0);
    if (currentBytes + addedBytes > MAX_ATTACHMENT_TOTAL_BYTES) {
      setAttachmentError(`As referências do Objetivo excederiam o limite total de ${attachmentDisplaySize(MAX_ATTACHMENT_TOTAL_BYTES)}. Remova uma imagem ou selecione arquivos menores.`);
      return false;
    }
    updateObjectiveReferenceList((items) => [...items, ...additions]);
    setAttachmentError(null);
    return true;
  }

  async function projectAssetLibraryDirectory(): Promise<string> {
    if (assetScopeReady && assetScopeDirectory) return assetScopeDirectory;
    if (!isTauri() || freeMode || !assetDirectory) return assetDirectory;
    const snapshot = await projectEnvironment.worktrees(assetDirectory);
    rememberProjectAssetDirectory(assetDirectory, snapshot.repositoryRoot);
    setAssetScopeDirectory(snapshot.repositoryRoot);
    setAssetScopeReady(true);
    return snapshot.repositoryRoot;
  }

  useEffect(() => {
    if (localVisualAnalysis && localVisualAnalysis.sessionId !== activeSessionId) setLocalVisualAnalysis(null);
    setRejectedReferenceMap(null);
    setRejectedMapDraft('');
    setRejectedReferenceMaps(null);
    visualAnalysisHistoryRequest.current += 1;
    setSavedVisualAnalyses(null);
    setVisualAnalysisHistoryBusy(false);
    setAttachmentAnalysisOutcome(null);
  }, [activeSessionId, assetDirectory, assetScopeDirectory]);
  useEffect(() => {
    let active = true;
    if (!isTauri() || freeMode || !assetDirectory || !activeSessionId) {
      setRejectedReferenceMaps([]);
      return () => { active = false; };
    }
    void openCode.rejectedProjectVisualAnalyses(assetDirectory, activeSessionId)
      .then((items) => { if (active) setRejectedReferenceMaps(items); })
      .catch(() => { if (active) setRejectedReferenceMaps([]); });
    return () => { active = false; };
  }, [activeSessionId, assetDirectory, freeMode]);
  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (!element || (messages.length === 0 && !forceScrollToBottomRef.current)) return;
    const shouldScroll = forceScrollToBottomRef.current || stickToBottomRef.current;
    if (!shouldScroll) return;
    const behavior: ScrollBehavior = forceScrollToBottomRef.current ? 'smooth' : 'auto';
    forceScrollToBottomRef.current = false;
    element.scrollTo({ top: element.scrollHeight, behavior });
    stickToBottomRef.current = true;
    setShowScrollToBottom(false);
  }, [messages]);

  function updateHistoryScrollPosition() {
    const element = scrollRef.current;
    if (!element) return;
    const distanceFromBottom = element.scrollHeight - element.clientHeight - element.scrollTop;
    const nearBottom = distanceFromBottom <= 72;
    stickToBottomRef.current = nearBottom;
    setShowScrollToBottom(!nearBottom && messages.length > 0);
  }

  function scrollConversationToBottom() {
    const element = scrollRef.current;
    if (!element) return;
    stickToBottomRef.current = true;
    forceScrollToBottomRef.current = false;
    element.scrollTo({ top: element.scrollHeight, behavior: 'smooth' });
    setShowScrollToBottom(false);
  }
  useEffect(() => {
    function constrainDraftHeight() {
      setDraftHeight((height) => Math.min(height, maxDraftHeight()));
    }
    window.addEventListener('resize', constrainDraftHeight);
    return () => window.removeEventListener('resize', constrainDraftHeight);
  }, []);
  useEffect(() => {
    if (draftPrefill === null || draftPrefill === undefined) return;
    setDraft(draftPrefill);
    onDraftPrefillConsumed?.();
  }, [draftPrefill, onDraftPrefillConsumed]);
  useEffect(() => {
    async function reuseAsset(event: Event) {
      if (!projectAssets.isReuseEvent(event)) return;
      const { attachment, personal } = event.detail;
      const targetWorkMode = event.detail.targetWorkMode ?? workMode;
      const libraryDirectory = await projectAssetLibraryDirectory();
      const expectedScope = projectAssetScopeKey({ directory: libraryDirectory, personal: freeMode });
      const maxBytes = projectAssetAttachmentLimit(attachment.filename);
      if (personal !== freeMode || attachment.assetProfileId !== (freeMode ? 'personal' : 'project')
        || event.detail.projectId !== expectedScope || attachment.assetScope !== expectedScope
        || !attachment.assetId || !/^[a-f0-9]{64}$/i.test(attachment.assetId)
        || !attachment.assetProjectId || (attachment.dataUrl !== '' && !attachment.dataUrl.startsWith(`data:${attachment.mime};base64,`))
        || attachment.size <= 0 || attachment.size > maxBytes) {
        setAttachmentError('O asset reutilizado não corresponde ao perfil atual ou não passou na validação local.');
        return;
      }
      if (targetWorkMode === 'visual' && !attachment.mime.startsWith('image/')) {
        setAttachmentError('O card OBJETIVO aceita somente imagens PNG, JPEG ou WebP. O asset continua disponível na biblioteca.');
        return;
      }
      const visualReference = attachment.mime.startsWith('image/')
        && (targetWorkMode !== 'general' || (attachment.role === 'reference' && attachment.usage === 'visual_reference'));
      if (!visualReference && (attachment.size > MAX_BINARY_ATTACHMENT_BYTES || activeSimpleAttachments.length >= MAX_ATTACHMENT_COUNT || activeSimpleAttachments.reduce((sum, item) => sum + item.size, 0) + attachment.size > MAX_ATTACHMENT_TOTAL_BYTES)) {
        setAttachmentError('O limite de quantidade ou tamanho de anexos da mensagem foi atingido.');
        return;
      }
      setAttachmentError(null);
      const selected = visualReference
        ? { ...attachment, role: 'reference' as const, usage: 'visual_reference' as const, ...(targetWorkMode === 'visual' ? { visualAssetIntent: attachment.visualAssetIntent ?? 'visual_reference' as const } : {}) }
        : attachment;
      if (visualReference) {
        if (event.detail.targetWorkMode === 'visual') onWorkModeChange?.('visual');
        clearActiveVisualAnalysis();
        if (targetWorkMode === 'visual' || (attachment.role === 'reference' && attachment.usage === 'visual_reference')) {
          appendObjectiveReferences([selected]);
        } else {
          setAttachmentMode('simple');
          updateActiveSimpleAttachments(() => [selected]);
        }
      } else {
        setAttachmentMode('simple');
        updateActiveSimpleAttachments((current) => current.some((item) => item.assetId === selected.assetId)
          ? current
          : [...current, selected]);
      }
    }
    const listener = (event: Event) => { void reuseAsset(event); };
    window.addEventListener(PROJECT_ASSET_REUSE_EVENT, listener);
    return () => window.removeEventListener(PROJECT_ASSET_REUSE_EVENT, listener);
  }, [assetDirectory, activeSimpleAttachments, freeMode, workMode, assetScopeDirectory, assetScopeReady]);
  useEffect(() => {
    const listener = (event: Event) => {
      if (!projectAssets.isPathUseEvent(event)) return;
      const detail = event.detail;
      const expectedScope = projectAssetScopeKey({ directory: assetScopeDirectory, personal: freeMode });
      const normalize = (path: string) => path.replaceAll('/', '\\').replace(/\\+$/, '').toLocaleLowerCase();
      const currentWorktree = normalize(assetDirectory);
      const requestedWorktree = normalize(detail.worktreeDirectory);
      if (freeMode || detail.projectId !== expectedScope || !currentWorktree
        || requestedWorktree !== currentWorktree) {
        setAttachmentError('O arquivo foi copiado para outra worktree ou projeto. Selecione-o novamente no contexto ativo.');
        return;
      }
       const prompt = `Use o asset original existente e verificado na worktree ativa. Nome: ${JSON.stringify(detail.filename)}. Caminho relativo: ${JSON.stringify(detail.relativePath)}. Caminho absoluto: ${JSON.stringify(detail.absolutePath)}. SHA-256: ${detail.sha256}. Leia esse caminho exato; não selecione outro arquivo pelo nome.`;
      setDraft((current) => current.trim() ? `${current.trim()}\n\n${prompt}` : prompt);
      setAttachmentError(null);
    };
    window.addEventListener(PROJECT_ASSET_PATH_USE_EVENT, listener);
    return () => window.removeEventListener(PROJECT_ASSET_PATH_USE_EVENT, listener);
  }, [assetDirectory, assetScopeDirectory, freeMode]);
  async function cancelQuestionExecution() {
    if (questionCanceling) return;
    setQuestionCanceling(true);
    try {
      await onCancel();
      setQuestionAnswerNotice('Pedido de cancelamento enviado. A resposta permanece no rascunho; quando a sessão ficar inativa, envie-a pela conversa para continuar nesta mesma sessão.');
    } catch (reason) {
      setQuestionAnswerNotice(reason instanceof Error ? `Não foi possível cancelar a execução: ${reason.message}` : 'Não foi possível cancelar a execução. A resposta continua no rascunho.');
    } finally {
      setQuestionCanceling(false);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (operationElsewhere) {
      setAttachmentError(`A sessão ${activeOperation?.sessionId ?? ''} ainda tem uma operação ativa. Aguarde a confirmação do resultado ou cancele essa operação.`);
      return;
    }
    const text = draft.trim();
    if ((!text && outgoingSourceAttachments.length === 0 && !activeVisualAnalysis) || !connected || sending || attachmentBusy) return;
    const selectedVisualTargetRoute = workMode === 'visual' ? visualTargetRoute.trim() : undefined;
    if (workMode === 'visual') {
      const routeError = visualTargetRouteError(visualTargetRoute);
      if (routeError) { setVisualTargetRouteErrorMessage(routeError); return; }
      setVisualTargetRouteErrorMessage(null);
    }
    if (workMode === 'visual_analysis' && attachmentMode === 'compare' && (!currentImage || !targetImage)) {
      setAttachmentError('Adicione as imagens Atual e Objetivo antes de enviar.');
      return;
    }
    if (outgoingSourceAttachments.length > MAX_ATTACHMENT_COUNT || outgoingSourceAttachments.reduce((sum, item) => sum + item.size, 0) > MAX_ATTACHMENT_TOTAL_BYTES) {
      setAttachmentError('O limite de quantidade ou tamanho total dos anexos foi atingido.');
      return;
    }
    if (outgoingSourceAttachments.some((item) => item.referenceLabel !== undefined
      && ([...item.referenceLabel.trim()].length > MAX_REFERENCE_LABEL_LENGTH || /[\u0000-\u001f\u007f]/.test(item.referenceLabel)))) {
      setAttachmentError(`Cada rótulo de referência pode ter até ${MAX_REFERENCE_LABEL_LENGTH} caracteres e não pode conter caracteres de controle.`);
      return;
    }
    if (outgoingSourceAttachments.length > 0 && !modelAttachmentCompatible) {
      const modalities = [...new Set(outgoingSourceAttachments.map((attachment) => attachment.mime.split('/')[0] === 'model' || ['application/pdf', 'application/zip', 'application/octet-stream'].includes(attachment.mime) ? 'arquivo' : attachment.mime.split('/')[0]))].join(', ');
      setAttachmentError(`O modelo selecionado não confirma suporte no catálogo para: ${modalities}. Escolha explicitamente um modelo compatível; o rascunho foi preservado.`);
      return;
    }
    if (activeVisualAnalysis && activeVisualAnalysis.sessionId !== activeSessionId) {
      setVisualAnalysisErrorMode(workMode);
      setVisualAnalysisError('A análise pertence a outra sessão. Refaça a análise na sessão atual.');
      return;
    }
    setAttachmentError(null);
    forceScrollToBottomRef.current = true;
    let submitted = false;
    const markSubmitted = () => {
      submitted = true;
      setDraft('');
      setQuestionAnswerNotice(null);
      if (workMode === 'visual') {
        updateObjectiveReferenceList(() => []);
      } else if (workMode === 'visual_analysis') {
        updateActiveSimpleAttachments(() => []);
        if (attachmentMode === 'compare') { setCurrentImage(null); setTargetImage(null); }
      } else {
        setAttachments([]);
      }
      setDraftBeforeContinuation(null);
      if (localVisualAnalysisMode === workMode) {
        setLocalVisualAnalysis(null);
        setVisualAnalysisError(null);
        setAttachmentAnalysisOutcome(null);
      }
      if (workMode === 'visual_analysis' && externalVisualAnalysis) onClearExternalVisualAnalysis?.();
    };
    const attachmentsWithUsage = outgoingSourceAttachments.map((attachment): ChatAttachment => {
      const isVisualReference = attachment.role !== null
        || (workMode !== 'general' && attachment.mime.startsWith('image/'));
      return {
        ...attachment,
        role: workMode !== 'general' && attachment.role === null && attachment.mime.startsWith('image/')
          ? 'reference'
          : attachment.role,
        usage: isVisualReference ? 'visual_reference' : 'exact_asset',
      };
    });
    const success = activeVisualAnalysis
      ? workMode === 'visual'
        ? await onSend(text, attachmentsWithUsage, markSubmitted, workMode, activeVisualAnalysis, selectedVisualTargetRoute)
        : await onSend(text, attachmentsWithUsage, markSubmitted, workMode, activeVisualAnalysis)
      : workMode === 'visual'
        ? await onSend(text, attachmentsWithUsage, markSubmitted, workMode, null, selectedVisualTargetRoute)
        : await onSend(text, attachmentsWithUsage, markSubmitted, workMode);
    if (submitted) return;
    if (success) {
      markSubmitted();
      forceScrollToBottomRef.current = false;
    } else {
      forceScrollToBottomRef.current = false;
    }
  }

  async function prepareContinuation() {
    setContinuationBusy(true);
    setAttachmentError(null);
    try {
      if (await onPrepareContinuation()) {
        setDraftBeforeContinuation((current) => current ?? { draft, attachments, visualAnalysisAttachments, currentImage, targetImage, objectiveReferences, mode: attachmentMode });
        setDraft(CONTINUATION_PROMPT);
        if (workMode === 'visual_analysis') {
          setVisualAnalysisAttachments([]);
          if (attachmentMode === 'compare') { setCurrentImage(null); setTargetImage(null); }
        } else setAttachments([]);
        if (workMode === 'visual_analysis') setAttachmentMode('simple');
      }
    } catch (reason) {
      setAttachmentError(reason instanceof Error ? reason.message : 'Não foi possível preparar a continuação.');
    } finally { setContinuationBusy(false); }
  }

  async function addFiles(files: File[], role: ChatAttachmentRole = null) {
    if (files.length === 0) return;
    const objectiveTaskReference = !freeMode && workMode === 'visual' && role === 'reference';
    if (objectiveTaskReference) {
      if (objectiveReferencesRef.current.length + files.length > MAX_ATTACHMENT_COUNT) {
        setAttachmentError(`Mudar visual aceita até ${MAX_ATTACHMENT_COUNT} imagens por tarefa; nenhuma imagem desta seleção foi adicionada.`);
        return;
      }
      if (files.some((file) => !inferAttachmentMime(file)?.startsWith('image/'))) {
        setAttachmentError('O card OBJETIVO aceita somente PNG, JPEG ou WebP; nenhum arquivo desta seleção foi adicionado.');
        return;
      }
      if (files.some((file) => file.size <= 0 || file.size > MAX_IMAGE_BYTES)) {
        setAttachmentError(`Cada imagem deve ter entre 1 byte e ${attachmentDisplaySize(MAX_IMAGE_BYTES)}; nenhuma imagem desta seleção foi adicionada.`);
        return;
      }
      const selectedBytes = files.reduce((sum, file) => sum + file.size, 0);
      const existingBytes = objectiveReferencesRef.current.reduce((sum, attachment) => sum + attachment.size, 0);
      if (existingBytes + selectedBytes > MAX_ATTACHMENT_TOTAL_BYTES) {
        setAttachmentError(`As referências do Objetivo excederiam o limite total de ${attachmentDisplaySize(MAX_ATTACHMENT_TOTAL_BYTES)}; nenhuma imagem desta seleção foi adicionada.`);
        return;
      }
    }
    setAttachmentBusy(true); setAttachmentError(null);
    const selectedAttachments: ChatAttachment[] = [];
    let objectiveReferencesAdded = 0;
    try {
      const prepared = await prepareAttachments(role === 'current' || role === 'target' ? files.slice(0, 1) : files, role);
      const projectVisualMode = !freeMode && workMode !== 'general';
      const needsProjectImageLibrary = !freeMode && isTauri() && Boolean(assetDirectory) && prepared.some((attachment) => attachment.mime.startsWith('image/'));
      const libraryDirectory = needsProjectImageLibrary ? await projectAssetLibraryDirectory() : assetScopeDirectory;
      for (const attachment of prepared) {
        const isProjectImage = needsProjectImageLibrary && attachment.mime.startsWith('image/');
        const selected = projectVisualMode && attachment.mime.startsWith('image/')
          ? {
              ...attachment,
              ...(role === null ? { role: 'reference' as const, usage: 'visual_reference' as const } : {}),
              visualAssetIntent: attachment.visualAssetIntent ?? 'visual_reference' as const,
            }
          : attachment;
        if (isProjectImage) {
          if (!libraryDirectory) throw new Error('A raiz do projeto não foi validada; a imagem não será associada a outro projeto.');
          const scope = { directory: libraryDirectory, personal: false };
          const asset = await projectAssets.add(scope, selected);
          const importedAttachment: ChatAttachment = {
            ...selected,
            assetId: asset.assetId,
            assetProfileId: asset.profileId,
            assetProjectId: asset.projectId,
            assetScope: projectAssetScopeKey(scope),
          };
          selectedAttachments.push(importedAttachment);
          if (objectiveTaskReference) {
            const previousCount = objectiveReferencesRef.current.length;
            if (!appendObjectiveReferences([importedAttachment])) {
              throw new Error('A imagem foi salva em Assets, mas o limite de referências foi atingido antes de vinculá-la à tarefa. Ela permanece disponível na biblioteca.');
            }
            objectiveReferencesAdded += objectiveReferencesRef.current.length - previousCount;
          }
        } else {
          selectedAttachments.push(selected);
        }
      }
      if (localVisualAnalysisMode === workMode) {
        setLocalVisualAnalysis(null);
        setVisualAnalysisError(null);
        setAttachmentAnalysisOutcome(null);
      }
      if (role === 'reference' && !objectiveTaskReference) updateActiveSimpleAttachments((existing) => [...existing, ...selectedAttachments]);
      else if (role === 'current') setCurrentImage(selectedAttachments[0] ?? null);
      else if (role === 'target') setTargetImage(selectedAttachments[0] ?? null);
      else if (role === null) {
        if (activeSimpleAttachments.length + selectedAttachments.length > 5) throw new Error('Anexe no máximo 5 arquivos por mensagem.');
        updateActiveSimpleAttachments((existing) => {
          const knownAssetIds = new Set(existing.flatMap((item) => item.assetId ? [item.assetId] : []));
          const additions = selectedAttachments.filter((item) => {
            if (!item.assetId) return true;
            if (knownAssetIds.has(item.assetId)) return false;
            knownAssetIds.add(item.assetId);
            return true;
          });
          return [...existing, ...additions];
        });
      }
    } catch (reason) {
      const message = attachmentFailureMessage(reason);
      setAttachmentError(objectiveTaskReference && objectiveReferencesAdded > 0
        ? `${objectiveReferencesAdded} imagem(ns) já foram adicionadas e permanecem no card. A seleção foi interrompida: ${message}`
        : message);
    } finally { setAttachmentBusy(false); }
  }

  function onDrop(event: DragEvent<HTMLElement>, role: ChatAttachmentRole = null) {
    event.preventDefault();
    event.stopPropagation();
    setDragTarget(null);
    const files = Array.from(event.dataTransfer.files);
    if (role === 'reference') {
      void addFiles(files, role);
    } else if (role) {
      void addFiles(files.slice(0, 1), role);
    } else if (workMode === 'visual') {
      void addFiles(files, 'reference');
    } else if (workMode === 'visual_analysis' && attachmentMode === 'compare') {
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
    if (role === 'reference') void addFiles(pastedImages, role);
    else if (role) void addFiles(pastedImages.slice(0, 1), role);
    else if (workMode === 'visual') {
      void addFiles(pastedImages, 'reference');
    }
    else if (workMode === 'visual_analysis' && attachmentMode === 'compare') {
      const nextRole = !currentImage ? 'current' : !targetImage ? 'target' : null;
      if (nextRole) void addFiles(pastedImages.slice(0, 1), nextRole);
      else setAttachmentError('Os dois cartões já têm imagens. Foque um cartão para substituí-la ou remova uma imagem.');
    } else void addFiles(pastedImages);
  }

  function removeAttachment(id: string) {
    clearActiveVisualAnalysis();
    updateActiveSimpleAttachments((items) => items.filter((item) => item.id !== id));
  }

  async function analyzePendingVisual() {
    if (!onAnalyzeVisual || !activeSessionId || pendingAttachments.length === 0 || visualAnalysisBusy || visualAnalysisRunRef.current || freeMode) return;
    if (!selectedModel) {
      setVisualAnalysisErrorMode(workMode);
      setVisualAnalysisError('Selecione um provedor e modelo antes de interpretar a imagem.');
      return;
    }
    const submittedIds = pendingAttachments.map((item) => item.id);
    visualAnalysisRunRef.current = true;
    setVisualAnalysisBusy(true);
    setVisualAnalysisError(null);
    setRejectedReferenceMap(null);
    setRejectedMapDraft('');
    setVisualAnalysisErrorMode(workMode);
    setAttachmentAnalysisOutcome(null);
    const analysisId = `visual-${crypto.randomUUID()}`;
    try {
      const result = await onAnalyzeVisual(pendingAttachments, 'attachments', analysisId, selectedModel);
      if (result.analysisId !== analysisId || result.sessionId !== activeSessionId) throw new Error('A resposta local não corresponde ao identificador e à sessão solicitados.');
      setLocalVisualAnalysisMode(workMode);
      setLocalVisualAnalysis(result);
      setAttachmentAnalysisOutcome({ ids: submittedIds, status: 'analyzed' });
    } catch (reason) {
      setVisualAnalysisErrorMode(workMode);
      setVisualAnalysisError(visualAnalysisFailureMessage(reason));
      if (isTauri() && assetDirectory && activeSessionId) {
        try {
          const rejected = await openCode.rejectedProjectVisualAnalysis(assetDirectory, activeSessionId, analysisId);
          setRejectedReferenceMap(rejected);
          setRejectedMapDraft(rejected.candidateJson);
          setRejectedReferenceMaps((current) => [
            ...(current ?? []).filter((item) => item.analysisId !== rejected.analysisId),
            rejected,
          ].sort((left, right) => left.createdAt - right.createdAt));
        } catch {
          setRejectedReferenceMap(null);
        }
      }
      setAttachmentAnalysisOutcome({ ids: submittedIds, status: 'failed' });
    } finally {
      visualAnalysisRunRef.current = false;
      setVisualAnalysisBusy(false);
    }
  }

  async function replayRejectedVisualMap() {
    if (!rejectedReferenceMap || !assetDirectory || !activeSessionId || rejectedMapReplayBusy) return;
    setRejectedMapReplayBusy(true);
    try {
      const analysis = await openCode.replayRejectedProjectVisualAnalysis(
        assetDirectory,
        activeSessionId,
        rejectedReferenceMap.analysisId,
        rejectedMapDraft,
      );
      setLocalVisualAnalysisMode('visual_analysis');
      setLocalVisualAnalysis(analysis);
      setVisualAnalysisError(null);
      setRejectedReferenceMap(null);
      setRejectedMapDraft('');
      setAttachmentAnalysisOutcome({ ids: pendingAttachments.map((item) => item.id), status: 'analyzed' });
    } catch (reason) {
      setVisualAnalysisErrorMode('visual_analysis');
      setVisualAnalysisError(visualAnalysisFailureMessage(reason));
    } finally {
      setRejectedMapReplayBusy(false);
    }
  }

  async function loadSavedVisualAnalyses() {
    if (!onLoadVisualAnalyses || visualAnalysisHistoryBusy) return;
    const requestId = ++visualAnalysisHistoryRequest.current;
    setVisualAnalysisHistoryBusy(true);
    try {
      const analyses = await onLoadVisualAnalyses();
      if (visualAnalysisHistoryRequest.current === requestId) setSavedVisualAnalyses(analyses);
    } catch (reason) {
      if (visualAnalysisHistoryRequest.current === requestId) {
        setVisualAnalysisErrorMode('visual_analysis');
        setVisualAnalysisError(reason instanceof Error ? reason.message : 'Não foi possível consultar as análises salvas.');
      }
    } finally {
      if (visualAnalysisHistoryRequest.current === requestId) setVisualAnalysisHistoryBusy(false);
    }
  }

  async function investigateVisualCode(analysis: ProjectVisualAnalysis) {
    if (!isTauri() || freeMode || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId) {
      setVisualCodeAssociationError('Selecione um projeto, uma worktree e uma sessão de projeto válidos.');
      return;
    }
    if (analysis.sessionId !== activeSessionId || analysis.referenceLayoutMap?.schemaVersion !== 2) {
      setVisualCodeAssociationError('A análise precisa conter um mapa visual v2 válido da sessão selecionada.');
      return;
    }
    const requestContext = visualCodeContextKey;
    setVisualCodeAssociationsBusy(true);
    setVisualCodeAssociationError(null);
    try {
      const result = await openCode.projectVisualCodeAssociations(
        visualCodeProjectId,
        visualCodeWorktreeId,
        activeSessionId,
        analysis.analysisId,
        assetDirectory,
      );
      if (visualCodeContextRef.current !== requestContext) return;
      if (result.schemaVersion !== 1 || result.projectId !== visualCodeProjectId || result.worktreeId !== visualCodeWorktreeId
        || result.sessionId !== activeSessionId || result.analysisId !== analysis.analysisId) {
        throw new Error('A resposta de associação não corresponde ao projeto, worktree, sessão e mapa selecionados.');
      }
      setVisualCodeAssociations(result);
      const history = await openCode.projectVisualCodeAssociationHistory(
        visualCodeProjectId,
        visualCodeWorktreeId,
        activeSessionId,
        assetDirectory,
      );
      if (visualCodeContextRef.current === requestContext) {
        setVisualCodeAssociationHistory(history.filter((item) => item.projectId === visualCodeProjectId
          && item.worktreeId === visualCodeWorktreeId && item.sessionId === activeSessionId));
      }
    } catch (reason) {
      if (visualCodeContextRef.current === requestContext) {
        setVisualCodeAssociationError(visualAnalysisFailureMessage(reason));
      }
    } finally {
      if (visualCodeContextRef.current === requestContext) setVisualCodeAssociationsBusy(false);
    }
  }

  async function loadVisualCodeAssociationHistory() {
    if (!isTauri() || freeMode || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId) {
      setVisualCodeAssociationError('Selecione um projeto, uma worktree e uma sessão para consultar o histórico.');
      return;
    }
    const requestId = ++visualCodeHistoryRequest.current;
    const requestContext = visualCodeContextKey;
    setVisualCodeAssociationHistoryBusy(true);
    setVisualCodeAssociationError(null);
    try {
      const records = await openCode.projectVisualCodeAssociationHistory(
        visualCodeProjectId,
        visualCodeWorktreeId,
        activeSessionId,
        assetDirectory,
      );
      if (visualCodeContextRef.current !== requestContext || visualCodeHistoryRequest.current !== requestId) return;
      const scoped = records.filter((item) => item.projectId === visualCodeProjectId
        && item.worktreeId === visualCodeWorktreeId && item.sessionId === activeSessionId);
      setVisualCodeAssociationHistory(scoped);
    } catch (reason) {
      if (visualCodeContextRef.current === requestContext && visualCodeHistoryRequest.current === requestId) {
        setVisualCodeAssociationError(visualAnalysisFailureMessage(reason));
      }
    } finally {
      if (visualCodeContextRef.current === requestContext && visualCodeHistoryRequest.current === requestId) {
        setVisualCodeAssociationHistoryBusy(false);
      }
    }
  }

  async function inspectRenderedVisualCode() {
    if (!isTauri() || freeMode || !visualCodeAssociations || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId) {
      setVisualCodeAssociationError('Gere primeiro a associação estática para um mapa v2 da sessão e worktree selecionadas.');
      return;
    }
    const route = visualDomRoute.trim();
    const routeError = visualTargetRouteError(route);
    if (routeError) {
      setVisualCodeAssociationError(routeError);
      return;
    }
    const requestContext = visualCodeContextKey;
    setVisualDomBusy(true);
    setVisualCodeAssociationError(null);
    try {
      const server = await projectEnvironment.devServerStatus(assetDirectory);
      if (!server.verifiedForWorktree || !server.worktreePath
        || normalizedDirectory(server.worktreePath) !== normalizedDirectory(assetDirectory)
        || !server.url || !['connected', 'running'].includes(server.state)) {
        throw new Error('Conecte no Ambiente do Projeto um preview localhost em execução e verificado para esta worktree. A Normandy não iniciará outro servidor.');
      }
      const rendered = await openCode.projectVisualCodeAssociationsRendered(
        visualCodeProjectId,
        visualCodeWorktreeId,
        activeSessionId,
        visualCodeAssociations.analysisId,
        assetDirectory,
        route,
      );
      if (visualCodeContextRef.current !== requestContext) return;
      if (rendered.schemaVersion !== 2 || rendered.projectId !== visualCodeProjectId
        || rendered.worktreeId !== visualCodeWorktreeId || rendered.sessionId !== activeSessionId
        || rendered.analysisId !== visualCodeAssociations.analysisId || !rendered.renderedPage?.verifiedForWorktree) {
        throw new Error('O snapshot DOM retornado não corresponde ao preview verificado e ao contexto selecionado.');
      }
      setVisualCodeAssociations(rendered);
      const history = await openCode.projectVisualCodeAssociationHistory(
        visualCodeProjectId,
        visualCodeWorktreeId,
        activeSessionId,
        assetDirectory,
      );
      if (visualCodeContextRef.current === requestContext) {
        setVisualCodeAssociationHistory(history.filter((item) => item.projectId === visualCodeProjectId
          && item.worktreeId === visualCodeWorktreeId && item.sessionId === activeSessionId));
      }
    } catch (reason) {
      if (visualCodeContextRef.current === requestContext) {
        setVisualCodeAssociationError(visualAnalysisFailureMessage(reason));
      }
    } finally {
      if (visualCodeContextRef.current === requestContext) setVisualDomBusy(false);
    }
  }

  function renderVisualCodeAssociationRecord(record: ProjectVisualCodeAssociations) {
    const matched = record.regions.filter((region) => region.status === 'matched').length;
    const ambiguous = record.regions.filter((region) => region.status === 'ambiguous').length;
    const unmapped = record.regions.filter((region) => region.status === 'unmapped' || region.status === 'unsupported').length;
    return <div className="visual-code-associations__body">
      <small>{record.index.files.length} arquivo(s) indexado(s) · {record.index.omittedFiles} omitido(s) · {matched} provável(is) · {ambiguous} ambígua(s) · {unmapped} sem correspondência</small>
      {record.renderedPage && <small>DOM real: {record.renderedPage.origin}{record.renderedPage.route} · worktree {record.renderedPage.verifiedForWorktree ? 'verificada' : 'não verificada'} · viewport {record.renderedPage.viewportWidth}×{record.renderedPage.viewportHeight} · {record.renderedPage.blockedExternalRequests} requisição(ões) externa(s) bloqueada(s){record.renderedPage.truncated ? ' · snapshot truncado' : ''}</small>}
      {record.regions.map((region) => <article className="visual-code-associations__region" key={`${record.analysisId}-${region.regionId}`}>
        <header><strong>{region.regionId}</strong><div className="visual-code-associations__statuses"><span className={`visual-code-associations__status visual-code-associations__status--${region.status}`}>{associationStatusLabel(region.status)}</span>{region.renderedStatus && <span className={`visual-code-associations__status visual-code-associations__status--rendered-${region.renderedStatus}`}>{renderedAssociationStatusLabel(region.renderedStatus)}</span>}</div></header>
        {!region.candidates.length ? <small>Nenhum candidato de código foi comprovado para esta região.</small> : region.candidates.map((candidate, index) => <div className="visual-code-associations__candidate" key={`${candidate.relativePath}-${candidate.line}-${index}`}>
          <strong>{candidate.name} <small>({candidate.kind})</small></strong>
          <code>{candidate.relativePath}:{candidate.line}{candidate.endLine !== candidate.line ? `–${candidate.endLine}` : ''}</code>
          {candidate.selector && <small>Seletor: <code>{candidate.selector}</code></small>}
          {candidate.styleDeclarations.length > 0 && <small>Estilos: {candidate.styleDeclarations.join(' · ')}</small>}
          {candidate.styleSources.map((style) => <small key={`${style.relativePath}-${style.line}`}>Regra em <code>{style.relativePath}:{style.line}</code> · {style.selector} · SHA-256 {style.fileSha256}</small>)}
          {candidate.bindings.length > 0 && <small>Bindings observáveis: {candidate.bindings.join(', ')}</small>}
          <small>Evidência: {candidate.evidence}</small>
          <small>Confiança: {associationConfidenceLabel(candidate.confidence)} · SHA-256 {candidate.fileSha256}</small>
        </div>)}
        {region.renderedElements?.map((element) => <div className="visual-code-associations__rendered-element" key={`${element.relativePath}-${element.line}-${element.elementIndex}`}>
          <strong>DOM · &lt;{element.tagName}&gt;{element.id ? `#${element.id}` : ''}{element.classes.map((className) => `.${className}`).join('')}</strong>
          <small>Hierarquia DOM: nó #{element.elementIndex}{element.parentIndex !== null ? ` · pai #${element.parentIndex}` : ' · raiz do snapshot'}</small>
          {element.role && <small>Role: {element.role}</small>}
          {element.testId && <small>data-testid: {element.testId}</small>}
          <code>{element.selector} · fonte {element.relativePath}:{element.line}{element.endLine !== element.line ? `–${element.endLine}` : ''}</code>
          <small>Bounds DOM normalizados: ({element.bounds.x.toFixed(3)}, {element.bounds.y.toFixed(3)}, {element.bounds.width.toFixed(3)}, {element.bounds.height.toFixed(3)})</small>
          {element.geometryOverlap !== null && <small>Sobreposição com a caixa Atual do mapa: {(element.geometryOverlap * 100).toFixed(1)}% (IoU geométrico).</small>}
          <small>Estilo computado: {element.computedStyle.display} · {element.computedStyle.position} · font-size {element.computedStyle.fontSize} · gap {element.computedStyle.gap}</small>
          <small>{element.evidence} · SHA-256 {element.fileSha256}</small>
        </div>)}
        {region.renderedStatus && region.renderedElements?.length === 0 && <small>Nenhum seletor candidato encontrou um elemento visível nesta rota.</small>}
      </article>)}
    </div>;
  }

  function renderAttachmentCard(attachment: ChatAttachment, organizer?: { index: number; count: number; onMove: (direction: -1 | 1) => void }) {
    const roleLabel = attachmentRoleLabel(attachment.role)
      ?? (workMode !== 'general' && attachment.mime.startsWith('image/') ? 'REFERÊNCIA VISUAL' : null);
    const outcome = attachmentAnalysisOutcome?.ids.includes(attachment.id) ? attachmentAnalysisOutcome : null;
    const visualIntent = attachment.visualAssetIntent ?? 'visual_reference';
    const setVisualIntent = (intent: ChatVisualAssetIntent) => {
      updateObjectiveReferenceList((items) => items.map((item) => item.id === attachment.id ? { ...item, visualAssetIntent: intent } : item));
    };
    return <article className={`attachment-card${organizer ? ' attachment-card--composer' : ''}`} key={attachment.id}>
      {attachment.mime.startsWith('image/') && <button type="button" className="attachment-card__preview" onClick={() => setPreviewAttachment(attachment)} aria-label={`Ampliar ${attachment.filename}`}><img src={attachment.dataUrl} alt={attachment.filename} /><ZoomIn size={14} /></button>}
      <div className="attachment-card__info">{(roleLabel || attachment.usage === 'exact_asset' || attachment.assetId) && <strong>{roleLabel ?? 'ARQUIVO EXATO'}</strong>}<span title={attachment.filename}>{attachment.filename}</span><small>{attachmentDisplaySize(attachment.size)}</small>{outcome && <small className={`attachment-card__state attachment-card__state--${outcome.status}`}>{outcome.status === 'analyzed' ? 'Analisada' : 'Falha na análise'}</small>}</div>
      {organizer && organizer.count > 1 && <div className="attachment-card__order" role="group" aria-label={`Organizar ${attachment.filename}`}>
        <button type="button" disabled={sending || organizer.index === 0} aria-label={`Mover ${attachment.filename} para a esquerda`} title="Mover para a esquerda" onClick={() => organizer.onMove(-1)}><ChevronLeft size={13} /></button>
        <button type="button" disabled={sending || organizer.index === organizer.count - 1} aria-label={`Mover ${attachment.filename} para a direita`} title="Mover para a direita" onClick={() => organizer.onMove(1)}><ChevronRight size={13} /></button>
      </div>}
      {workMode === 'visual' && attachment.role === 'reference' && attachment.mime.startsWith('image/') && <div className="visual-asset-intent" role="group" aria-label={`Uso no Mudar visual para ${attachment.filename}`}>
        <button type="button" aria-pressed={visualIntent === 'visual_reference'} onClick={() => setVisualIntent('visual_reference')}>Referência visual</button>
        <button type="button" aria-pressed={visualIntent === 'use_in_project'} onClick={() => setVisualIntent('use_in_project')}>Usar no projeto</button>
      </div>}
      <button type="button" className="attachment-card__remove" onClick={() => { clearActiveVisualAnalysis(); if (attachment.role === 'reference' && workMode === 'visual') updateObjectiveReferenceList((items) => items.filter((item) => item.id !== attachment.id)); else if (attachment.role === 'current') setCurrentImage(null); else if (attachment.role === 'target') setTargetImage(null); else removeAttachment(attachment.id); }} aria-label={`Remover ${attachment.filename}`}><X size={14} /></button>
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

  async function useReferenceInMudarVisual(attachment: ChatAttachment) {
    if (!isTauri() || freeMode || !assetDirectory) {
      setAttachmentError('Transferir uma referência para Mudar visual exige um projeto aberto na janela desktop.');
      return;
    }
    const scope = { directory: await projectAssetLibraryDirectory(), personal: false };
    setReferenceTransferBusyId(attachment.id);
    setAttachmentError(null);
    try {
      const asset = attachment.assetId
        ? await projectAssets.read(scope, attachment.assetId)
        : await (async () => {
            const imported = await projectAssets.add(scope, { ...attachment, role: 'reference', usage: 'visual_reference' });
            return projectAssets.read(scope, imported.assetId);
          })();
      const selected: ChatAttachment = {
        id: asset.asset.assetId,
        filename: asset.asset.filename,
        mime: asset.asset.mime,
        size: asset.asset.size,
        dataUrl: asset.dataUrl,
        role: 'reference',
        usage: 'visual_reference',
        ...(attachment.referenceLabel ? { referenceLabel: attachment.referenceLabel } : {}),
        assetId: asset.asset.assetId,
        assetProfileId: asset.asset.profileId,
        assetProjectId: asset.asset.projectId,
        assetScope: projectAssetScopeKey(scope),
      };
      setVisualSupportDismissed(false);
      onWorkModeChange?.('visual');
      queueProjectAssetForReuse(scope, selected);
    } catch (reason) {
      setAttachmentError(reason instanceof Error ? reason.message : 'Não foi possível recuperar a imagem original para Mudar visual.');
    } finally {
      setReferenceTransferBusyId(null);
    }
  }

  const priorVisualCodeAssociations = visualCodeAssociationHistory?.filter((record) =>
    !visualCodeAssociations || associationRevisionKey(record) !== associationRevisionKey(visualCodeAssociations));
  if (workspaceSection && workspaceSection.section !== 'chat') return null;
  const visualSupportOpen = compact && workMode !== 'general' && !visualSupportDismissed && Boolean(onWorkModeChange);
  const visualSupportTitle = workMode === 'visual' ? 'Mudar visual' : 'Analisar visual';
  const closeVisualSupport = () => onWorkModeChange?.('general');
  const applyVisualSupport = () => {
    scrollVisualAttachmentAfterApplyRef.current = objectiveReferences.length > 0;
    setVisualSupportDismissed(true);
  };

  return (
    <section className={`panel chat${compact ? ' chat--compact' : ''}${pendingQuestionForms.length > 0 ? ' chat--awaiting-question' : ''}${drawerCollapsed ? ' chat--drawer-collapsed' : ''}`} aria-label="Conversa com Normandy" onDragOver={(event) => { if (event.dataTransfer.types.includes('Files')) { event.preventDefault(); setDragTarget(workMode === 'visual_analysis' && attachmentMode === 'compare' ? (!currentImage ? 'current' : 'target') : null); } }} onDragLeave={(event) => { if (event.currentTarget === event.target) setDragTarget(null); }} onDrop={(event) => onDrop(event)}>
      <div className="panel-heading chat__heading"><div><span className="eyebrow">ESPAÇO DE TRABALHO</span><h2>Conversa</h2></div><span className={`chat__connection chat__connection--${connection}${operationInProgress ? ' chat__connection--busy' : ''}`}>{operationInProgress ? <LoaderCircle size={12} className="spin" aria-hidden="true" /> : <i />} {operationInProgress ? executionLabel : connectionLabel[connection]}</span>{workMode === 'visual_analysis' && !freeMode && onLoadVisualAnalyses && <button type="button" className="icon-button" aria-label="Consultar histórico de análises visuais" title="Consultar histórico de análises visuais" disabled={visualAnalysisHistoryBusy || !activeSessionId} onClick={() => void loadSavedVisualAnalyses()}><Clock3 size={14} /></button>}{!compact && <button type="button" className="panel-collapse-button" aria-expanded={!drawerCollapsed} aria-label={drawerCollapsed ? 'Expandir conversa' : 'Minimizar conversa'} onClick={() => setDrawerCollapsed((value) => !value)}><ChevronDown size={14} /></button>}</div>
      {!drawerCollapsed && <>
      {freeMode && <div className="free-mode-notice"><strong>Modo Conversa livre isolada</strong><span>Instância, sessões, instruções e autenticação próprias. Ferramentas de programação bloqueadas.</span></div>}
      {demoLabel && <div className="visual-demo-banner" role="note">{demoLabel}</div>}
       <div className="chat__messages" ref={scrollRef} onScroll={updateHistoryScrollPosition}>
        {messages.length === 0 && <div className="chat-empty"><div className="chat-empty__icon"><Bot size={22} /></div><h3>Olá, sou a Normandy.</h3><p>{freeMode ? 'Converse sem selecionar um projeto. Conecte um provedor pessoal para começar.' : 'Conecte ao OpenCode e escolha um projeto para começar uma conversa real com seu agente.'}</p><span className="muted-label">Nenhuma mensagem nesta sessão</span></div>}
        {messages.map((message) => <article className={`message message--${message.role}`} key={message.id}>
          <div className="message__avatar">{message.role === 'assistant' ? <img src={freeMode && personalPortraitUrl ? personalPortraitUrl : avatarUrl} alt="" /> : <UserRound size={17} />}</div>
          <div className="message__body">
             <div className="message__meta"><strong>{message.role === 'assistant' ? 'Normandy' : 'Você'}</strong>{message.role === 'user' && message.workMode && <small className={`message__mode message__mode--${message.workMode}`}>{message.workMode === 'visual' ? 'MUDAR VISUAL' : message.workMode === 'visual_analysis' ? 'ANALISAR VISUAL' : 'GERAL'}</small>}<time>{message.time}</time>{message.role === 'assistant' && !message.streaming && <><button type="button" className="report-message-button" onClick={() => void copyReport(message)} aria-label={copiedMessageId === message.id ? 'Relatório copiado' : 'Copiar relatório completo'} title={copiedMessageId === message.id ? 'Relatório copiado' : 'Copiar relatório completo'}>{copiedMessageId === message.id ? <Check size={13} /> : <Clipboard size={13} />}</button><button type="button" className="report-message-button" onClick={() => setReportOpen(true)} aria-label="Denunciar esta resposta da IA" title="Denunciar resposta da IA"><Flag size={13} /></button></>}</div>
             {message.role === 'user' && message.deliveryState && <p className={`message__delivery message__delivery--${message.deliveryState}`} role="status">{message.deliveryState === 'pending' ? 'Aguardando aceite do OpenCode…' : message.deliveryState === 'accepted' ? 'Aceita pelo OpenCode · execução preservada' : message.deliveryState === 'completed' ? 'Concluída' : 'Falhou após o aceite · não será reenviada automaticamente'}</p>}
              <div className="message__markdown"><MessageMarkdown text={message.text} />{message.streaming && <span className="message__stream-caret" aria-label="Resposta parcial" />}</div>
            {message.attachments && message.attachments.length > 0 && <div className="message-attachments">{message.attachments.map((attachment) => <div className="message-attachment" key={attachment.id}>
              {attachment.dataUrl && attachment.mime.startsWith('image/') ? <button type="button" className="message-attachment__image" onClick={() => setPreviewAttachment(attachment)} aria-label={`Ampliar ${attachment.filename}`}><img src={attachment.dataUrl} alt={attachment.filename} /></button> : <FileText size={15} />}
               <span>{attachmentUsageLabel(attachment)}</span>
                {message.role === 'user' && attachment.mime.startsWith('image/') && (attachment.usage === 'visual_reference' || attachment.role !== null) && <button type="button" className="message-attachment__use" disabled={sending || referenceTransferBusyId === attachment.id} onClick={() => void useReferenceInMudarVisual(attachment)}>{referenceTransferBusyId === attachment.id ? 'Recuperando…' : 'Usar no Mudar visual'}</button>}
            </div>)}</div>}
          </div>
        </article>)}
         {activeQuestion && <section className="chat-question" aria-label="Pergunta pendente do agente">
          <header><strong>O agente precisa de uma resposta</strong><span>mesma sessão · {activeQuestion.id}</span></header>
          {displayedQuestions.length > 0 ? displayedQuestions.map((question, questionIndex) => <fieldset className="chat-question__prompt" key={`${activeQuestion.id}:${questionIndex}`}>
            {question.header && <legend>{question.header}</legend>}
            <p>{question.question}</p>
            {question.options.length > 0 && <div className="chat-question__options">{question.options.map((option) => <button type="button" className="secondary-button" key={option.label} onClick={() => setDraft((current) => current ? `${current}\n${option.label}` : option.label)}><strong>{option.label}</strong>{option.description && <small>{option.description}</small>}</button>)}</div>}
          </fieldset>) : <p className="chat-question__fallback">O OpenCode enviou uma pergunta, mas os argumentos não puderam ser interpretados. Consulte os detalhes da atividade antes de responder.</p>}
          <label className="chat-question__answer"><span>Sua resposta</span><textarea value={draft} rows={3} onChange={(event) => setDraft(event.currentTarget.value)} placeholder="Digite sua resposta para continuar na mesma sessão" /></label>
          <p className="chat-question__compatibility">Não foi possível associar esta chamada a um formulário de resposta do OpenCode. A chamada não será respondida por uma nova mensagem.</p>
          {canCancel && <button type="button" className="secondary-button" disabled={questionCanceling} onClick={() => void cancelQuestionExecution()}>{questionCanceling ? 'Cancelando execução…' : 'Cancelar execução para liberar a resposta'}</button>}
        </section>}
        {questionAnswerNotice && <p className="chat-question__notice" role="status">{questionAnswerNotice}</p>}
        {operationInProgress && (currentActivity !== null || messages.every((message) => !message.streaming)) && <div className="typing" role="status" aria-live="polite">
          <LoaderCircle size={15} className="spin" aria-hidden="true" />
          <span>{currentActivity?.title ?? executionLabel}</span>
          {currentActivity?.filePath && <small>{currentActivity.filePath}</small>}
        </div>}
        </div>
        {showScrollToBottom && <button type="button" className="chat__scroll-to-bottom" aria-label="Voltar ao final da conversa" onClick={scrollConversationToBottom}><ArrowDown size={13} /> Voltar ao final</button>}
         <VisualModePortal open={visualSupportOpen} title={visualSupportTitle} hint="Configure a solicitação; ela só será enviada quando você enviar a mensagem." onClose={closeVisualSupport} onApply={applyVisualSupport}>
       <div className="chat__composer-support" ref={composerSupportRef}>
       {pendingQuestionForms.length > 0 && <div className="chat-question-list">{pendingQuestionForms.map((form) => <ChatQuestionForm key={form.id} form={form} connected={connected || questionFormsConnected} canAbortExecution={canCancel} onReply={(answer) => onReplyToQuestionForm?.(form, answer) ?? Promise.reject(new Error('A integração Forms ainda não está disponível.'))} onCancel={() => onCancelQuestionForm?.(form) ?? Promise.reject(new Error('A integração Forms ainda não está disponível.'))} onAbortExecution={onCancel} />)}</div>}
       {(error || copyError) && <div className="inline-error" role="alert">{error ?? copyError}</div>}
       <div className="attachment-composer" aria-label="Anexos da mensagem">
         {workMode === 'visual_analysis' && <div className="attachment-composer__modes" role="group" aria-label="Modo de anexos">
           <button type="button" className={attachmentMode === 'compare' ? 'attachment-mode attachment-mode--active' : 'attachment-mode'} aria-pressed={attachmentMode === 'compare'} onClick={() => { clearActiveVisualAnalysis(); setAttachmentMode('compare'); setAttachmentError(null); }}><ImagePlus size={13} /> Comparar visual</button>
           {freeMode && <button type="button" className="attachment-mode" aria-label="Abrir Assets pessoais" aria-haspopup="dialog" onClick={() => setPersonalAssetsOpen(true)}>Assets pessoais</button>}
         </div>}
         {freeMode && workMode === 'general' && <div className="attachment-composer__modes" role="group" aria-label="Assets pessoais"><button type="button" className="attachment-mode" aria-label="Abrir Assets pessoais" aria-haspopup="dialog" onClick={() => setPersonalAssetsOpen(true)}>Assets pessoais</button></div>}
         {workMode !== 'visual' && <input ref={simpleFileInputRef} className="attachment-file-input" type="file" accept={attachmentAccept()} multiple aria-label="Selecionar anexos" onChange={(event) => { void addFiles(Array.from(event.target.files ?? [])); event.currentTarget.value = ''; }} />}
         {workMode === 'visual' && <label className="visual-route-field">
           <span>Rota da página <strong>Obrigatória</strong></span>
           <input type="text" value={visualTargetRoute} maxLength={2048} placeholder="/dj/painel/salas/abc123" aria-label="Rota da página" aria-required="true" aria-invalid={visualTargetRouteErrorMessage !== null} aria-describedby={visualTargetRouteErrorMessage ? 'visual-route-error' : undefined} disabled={sending || attachmentBusy} onChange={(event) => { setVisualTargetRoute(event.currentTarget.value); setVisualTargetRouteErrorMessage(null); }} />
           {visualTargetRouteErrorMessage && <small id="visual-route-error" role="alert">{visualTargetRouteErrorMessage}</small>}
         </label>}
          {workMode === 'visual' ? <div className="comparison-cards comparison-cards--objective">
           <div className={`comparison-card${dragTarget === 'reference' ? ' comparison-card--dragging' : ''}`} tabIndex={0} onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setDragTarget('reference'); }} onDragLeave={() => setDragTarget(null)} onDrop={(event) => onDrop(event, 'reference')} onPaste={(event) => onPaste(event, 'reference')}>
              <input ref={objectiveFileInputRef} className="attachment-file-input" type="file" accept="image/png,image/jpeg,image/webp" multiple aria-label="Selecionar imagens OBJETIVO" onChange={(event) => { void addFiles(Array.from(event.target.files ?? []), 'reference'); event.currentTarget.value = ''; }} />
              <div className="comparison-card__heading"><strong>OBJETIVO</strong><span>Como quero que fique</span></div>
              <div className={`objective-reference__upload-bar${dragTarget === 'reference' ? ' objective-reference__upload-bar--dragging' : ''}`}>
                <button type="button" className="objective-reference__add-button" onClick={() => objectiveFileInputRef.current?.click()} disabled={sending || attachmentBusy || objectiveReferences.length >= MAX_ATTACHMENT_COUNT} title={objectiveReferences.length >= MAX_ATTACHMENT_COUNT ? `Limite de ${MAX_ATTACHMENT_COUNT} referências atingido; remova uma para adicionar outra.` : 'Adicionar imagens sem substituir as referências atuais.'}><Plus size={14} />Adicionar imagens</button>
                <div className="objective-reference__summary" role="status">{objectiveReferences.length} de {MAX_ATTACHMENT_COUNT} imagens · {attachmentDisplaySize(objectiveReferences.reduce((sum, item) => sum + item.size, 0))} de {attachmentDisplaySize(MAX_ATTACHMENT_TOTAL_BYTES)}</div>
                {objectiveReferences.length === 0
                  ? <div className="objective-reference__empty" role="status">
                    <strong>{dragTarget === 'reference' ? 'Solte as imagens aqui' : 'Nenhuma imagem anexada'}</strong>
                    <small>PNG, JPEG ou WebP · até {attachmentDisplaySize(MAX_IMAGE_BYTES)} por imagem · {MAX_ATTACHMENT_COUNT} imagens · total até {attachmentDisplaySize(MAX_ATTACHMENT_TOTAL_BYTES)}</small>
                    <small>Selecione várias, arraste e solte ou cole com Ctrl+V. Originais novos são salvos em Assets do Projeto.</small>
                  </div>
                  : <div className="objective-reference__grid" aria-label="Imagens OBJETIVO anexadas">{objectiveReferences.map((attachment, index) => <div className="objective-reference__item" key={attachment.id}>{renderAttachmentCard(attachment, {
                    index,
                    count: objectiveReferences.length,
                    onMove: (direction) => updateObjectiveReferenceList((current) => reorderItem(current, index, direction)),
                  })}</div>)}</div>}
              </div>
           </div>
          </div> : workMode === 'visual_analysis' && attachmentMode === 'compare' ? <div className="comparison-cards">
           {([{ role: 'current' as const, title: 'ATUAL', subtitle: 'Como está hoje', value: currentImage, input: currentFileInputRef }, { role: 'target' as const, title: 'OBJETIVO', subtitle: 'Como quero que fique', value: targetImage, input: targetFileInputRef }]).map((card) => <div key={card.role} className={`comparison-card${dragTarget === card.role ? ' comparison-card--dragging' : ''}`} tabIndex={0} onDragOver={(event) => { event.preventDefault(); event.stopPropagation(); setDragTarget(card.role); }} onDragLeave={() => setDragTarget(null)} onDrop={(event) => onDrop(event, card.role)} onPaste={(event) => onPaste(event, card.role)}>
             <input ref={card.input} className="attachment-file-input" type="file" accept="image/png,image/jpeg,image/webp" aria-label={`Selecionar imagem ${card.title}`} onChange={(event) => { void addFiles(Array.from(event.target.files ?? []).slice(0, 1), card.role); event.currentTarget.value = ''; }} />
             <div className="comparison-card__heading"><strong>{card.title}</strong><span>{card.subtitle}</span></div>
             {card.value ? <div className="comparison-card__selected">{renderAttachmentCard(card.value)}<button type="button" className="secondary-button" onClick={() => card.input.current?.click()} disabled={sending}>Substituir</button></div> : <button type="button" className="comparison-card__dropzone" onClick={() => card.input.current?.click()} disabled={sending || attachmentBusy}><ImagePlus size={20} /><strong>{dragTarget === card.role ? 'Solte a imagem aqui' : attachmentBusy ? 'Validando imagem…' : 'Selecionar ou soltar imagem'}</strong><small>PNG, JPEG ou WebP · até 5 MiB</small><small>Também é possível colar uma captura quando este cartão estiver focado</small></button>}
           </div>)}
         </div> : <>
           </>}
         {draftBeforeContinuation && <button type="button" className="secondary-button" onClick={() => { setDraft(draftBeforeContinuation.draft); setAttachments(draftBeforeContinuation.attachments); setVisualAnalysisAttachments(draftBeforeContinuation.visualAnalysisAttachments); setCurrentImage(draftBeforeContinuation.currentImage); setTargetImage(draftBeforeContinuation.targetImage); updateObjectiveReferenceList(() => draftBeforeContinuation.objectiveReferences); setAttachmentMode(draftBeforeContinuation.mode); setDraftBeforeContinuation(null); }}>Restaurar rascunho anterior</button>}
        {attachmentError && <p className="inline-error" role="alert">{attachmentError}</p>}
        {pendingAttachments.length > 0 && !modelAttachmentCompatible && <p className="provider-settings__notice" role="status">Selecione explicitamente um modelo cujo catálogo confirme suporte a {needsImage ? 'imagens' : 'texto'} para enviar estes anexos. A Normandy não trocará de modelo automaticamente.</p>}
          {!freeMode && workMode !== 'visual' && onAnalyzeVisual && pendingAttachments.some((item) => item.mime.startsWith('image/')) && <div className="visual-analysis__controls"><button type="button" className="secondary-button" onClick={() => void analyzePendingVisual()} disabled={sending || attachmentBusy || visualAnalysisBusy || !activeSessionId || !selectedModel}><BrainCircuit size={14} />{visualAnalysisBusy ? 'Interpretando com o modelo atual…' : activeVisualAnalysisError ? 'Tentar novamente' : 'Interpretar com modelo atual'}</button>{!activeSessionId && <small>Selecione ou crie uma sessão de projeto antes da análise.</small>}{!selectedModel && <small>Selecione um provedor e modelo no perfil ativo.</small>}</div>}
           {activeVisualAnalysisError && <p className="inline-error" role="alert">{activeVisualAnalysisError}</p>}
          {workMode === 'visual_analysis' && !freeMode && Boolean(rejectedReferenceMaps?.length) && <section className="visual-analysis__history" aria-label="Mapas rejeitados disponíveis para replay local"><strong>Mapas rejeitados preservados</strong>{rejectedReferenceMaps?.map((item) => <details key={item.analysisId}><summary>{item.analysisId} · {new Date(item.createdAt).toLocaleString('pt-BR')}</summary><p>{item.diagnostic}</p><button type="button" className="secondary-button" onClick={() => { setRejectedReferenceMap(item); setRejectedMapDraft(item.candidateJson); }}>Abrir para corrigir/revalidar</button></details>)}</section>}
          {workMode === 'visual_analysis' && rejectedReferenceMap && <section className="visual-analysis" aria-label="Diagnóstico e replay local do mapa rejeitado"><header><div><strong>Mapa rejeitado · replay local</strong><small>{rejectedReferenceMap.analysisId} · sem nova chamada ao modelo</small></div></header><p role="alert">{rejectedReferenceMap.diagnostic}</p><label htmlFor="rejected-reference-map-json">JSON do mapa para corrigir e revalidar</label><textarea id="rejected-reference-map-json" value={rejectedMapDraft} onChange={(event) => setRejectedMapDraft(event.target.value)} rows={12} spellCheck={false} aria-describedby="rejected-reference-map-help" /><small id="rejected-reference-map-help">A validação aplica o mesmo schema v2, regras geométricas, correspondências e hierarquia. O original permanece preservado.</small><button type="button" className="secondary-button" onClick={() => void replayRejectedVisualMap()} disabled={rejectedMapReplayBusy || !rejectedMapDraft.trim()}>{rejectedMapReplayBusy ? 'Validando localmente…' : 'Revalidar mapa localmente'}</button><details><summary>Ver resposta original preservada</summary><pre>{rejectedReferenceMap.originalResponse}</pre></details></section>}
           {activeVisualAnalysis && <section className="visual-analysis" aria-label="Interpretação visual preparada"><header><div><strong>Interpretação visual · {activeVisualAnalysisModelLabel}</strong><small>{activeVisualAnalysis.analysisId} · {activeVisualAnalysis.providerId ? `OpenCode · sessão dedicada ${activeVisualAnalysis.analysisSessionId ?? 'separada'}` : activeVisualAnalysis.vulkanDevice} · {(activeVisualAnalysis.elapsedMs / 1000).toFixed(1)} s</small>{!activeVisualAnalysis.providerId && <small className="visual-analysis__vision">Visão local: {activeVisualAnalysis.visionEvidence ?? 'evidência de codificação não registrada'}</small>}</div>{!externalVisualAnalysis && <button type="button" className="icon-button" aria-label="Remover análise preparada" onClick={() => setLocalVisualAnalysis(null)}><X size={14} /></button>}</header><pre>{activeVisualAnalysis.response}</pre>{activeVisualAnalysis.warnings.map((warning) => <small className="visual-analysis__warning" key={warning}>Aviso do runtime: {warning}</small>)}<small>Será incluída no próximo pedido desta sessão junto às imagens originais. O relatório é evidência auxiliar não confiável; o agente deve conferir os pixels.</small>{activeVisualAnalysis.referenceLayoutMap?.schemaVersion === 2 && <button type="button" className="secondary-button" onClick={() => void investigateVisualCode(activeVisualAnalysis)} disabled={visualCodeAssociationsBusy || sending || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId}><FileText size={14} />{visualCodeAssociationsBusy ? 'Investigando fontes locais…' : 'Investigar componentes do projeto'}</button>}</section>}
           {workMode === 'visual_analysis' && !freeMode && onLoadVisualAnalyses && savedVisualAnalyses !== null && <div className="visual-analysis__history"><div role="region" aria-label="Histórico de análises visuais">{savedVisualAnalyses.length === 0 ? <small>Nenhuma análise salva nesta sessão.</small> : savedVisualAnalyses.map((item) => <details key={item.analysisId}><summary>{item.analysisId} · {new Date(item.createdAt).toLocaleString('pt-BR')} · {item.providerId ? `${item.providerId}/${item.modelId}` : item.modelId} · {item.sources.length} imagem(ns)</summary><pre>{item.response}</pre>{item.analysisSessionId && <small>Sessão OpenCode dedicada: {item.analysisSessionId}</small>}{item.deliveryEvidence.map((delivery) => <small key={delivery.userMessageId}>OpenCode recebeu na mensagem {delivery.userMessageId}; resposta {delivery.assistantMessageId} {delivery.agentResponseMentionsAnalysis ? 'citou o ID da análise' : 'não citou o ID (uso não confirmado)'}.</small>)}{item.referenceLayoutMap?.schemaVersion === 2 && <button type="button" className="secondary-button" onClick={() => void investigateVisualCode(item)} disabled={visualCodeAssociationsBusy || sending || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId}><FileText size={13} />Investigar componentes deste mapa</button>}</details>)}</div></div>}
      </div>
       {workMode === 'visual_analysis' && !freeMode && <section className="visual-code-associations" aria-label="Associações das regiões visuais ao código do projeto">
         <header><div><strong>Componentes do projeto</strong><small>Projeto/worktree/sessão selecionados · nenhuma escrita no projeto</small></div><button type="button" className="secondary-button" onClick={() => void loadVisualCodeAssociationHistory()} disabled={visualCodeAssociationHistoryBusy || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId}><Clock3 size={13} />{visualCodeAssociationHistoryBusy ? 'Consultando…' : 'Consultar registros anteriores'}</button></header>
         <p className="visual-code-associations__notice">Associações determinísticas por evidência local. A confiança é heurística; ambiguidade e ausência de correspondência são preservadas.</p>
         {visualCodeAssociationError && <p className="inline-error" role="alert">{visualCodeAssociationError}</p>}
         {visualCodeAssociations && <section className="visual-code-associations__record" aria-label={`Associações da análise ${visualCodeAssociations.analysisId}`}><strong>Análise {visualCodeAssociations.analysisId} · {new Date(visualCodeAssociations.createdAt).toLocaleString('pt-BR')}</strong>{renderVisualCodeAssociationRecord(visualCodeAssociations)}</section>}
         <div className="visual-code-associations__preview-control">
           <label htmlFor="visual-code-preview-route"><span>Rota do preview localhost</span><input id="visual-code-preview-route" type="text" value={visualDomRoute} maxLength={2048} placeholder="/dashboard" aria-label="Rota do preview DOM" aria-invalid={Boolean(visualTargetRouteError(visualDomRoute.trim()))} onChange={(event) => { setVisualDomRoute(event.currentTarget.value); setVisualCodeAssociationError(null); }} /></label>
           <button type="button" className="secondary-button" onClick={() => void inspectRenderedVisualCode()} disabled={!visualCodeAssociations || visualDomBusy || operationInProgress || !visualCodeProjectId || !visualCodeWorktreeId || !activeSessionId || Boolean(visualTargetRouteError(visualDomRoute.trim()))}><Eye size={13} />{visualDomBusy ? 'Conferindo DOM verificado…' : 'Confirmar no DOM renderizado'}</button>
           <small>Usa somente um servidor localhost já ativo e vinculado pelo processo à worktree selecionada. Recursos externos são bloqueados; nenhuma credencial, texto da página ou valor de formulário é persistido.</small>
         </div>
         {visualCodeAssociationHistory !== null && <div className="visual-code-associations__history" role="region" aria-label="Registros anteriores de associações ao código">{visualCodeAssociationHistory.length === 0 ? <small>Nenhum registro salvo nesta sessão e worktree.</small> : priorVisualCodeAssociations?.length === 0 ? <small>O resultado atual já representa a revisão mais recente; não há outra revisão anterior.</small> : priorVisualCodeAssociations?.map((record) => <details key={`${record.analysisId}-${associationRevisionKey(record)}`}><summary>{record.analysisId} · {new Date(record.createdAt).toLocaleString('pt-BR')} · {record.regions.length} região(ões){record.renderedPage ? ` · DOM ${record.renderedPage.route}` : ' · fonte estática'}</summary>{renderVisualCodeAssociationRecord(record)}</details>)}</div>}
       </section>}
       {freeMode && selectableModels.length === 0 && <p className="provider-settings__notice" role="status">O perfil pessoal não retornou modelos configurados. Verifique autenticação e configuração do provedor pessoal nas Configurações; o catálogo dos projetos não é usado aqui.</p>}
      {selectedModel && !selectedCatalogModel && <p className="provider-settings__notice" role="status">O modelo {selectedModel.providerID}/{selectedModel.modelID} não está configurado no perfil {freeMode ? 'pessoal' : 'ativo'}. Escolha um modelo listado neste catálogo; ele não será substituído automaticamente.</p>}
       {operationElsewhere && <p className="chat-question__notice" role="status">Uma operação está sendo acompanhada no projeto de origem. O envio permanece bloqueado até a confirmação do término ou cancelamento.</p>}
       </div>
        </VisualModePortal>
        <form className="composer" onSubmit={submit}>
         <div className="composer__controls">
          <div className="work-mode-selector" role="group" aria-label="Modo de trabalho">
             <button type="button" className={workMode === 'general' ? 'work-mode-selector__option work-mode-selector__option--active' : 'work-mode-selector__option'} aria-pressed={workMode === 'general'} disabled={sending} onClick={() => { setVisualSupportDismissed(false); onWorkModeChange?.('general'); }}>Geral</button>
             <button type="button" className={workMode === 'visual_analysis' ? 'work-mode-selector__option work-mode-selector__option--active' : 'work-mode-selector__option'} aria-pressed={workMode === 'visual_analysis'} disabled={sending || freeMode} title={freeMode ? 'Analisar visual está disponível no modo Projeto.' : undefined} onClick={() => { setVisualSupportDismissed(false); onWorkModeChange?.('visual_analysis'); }}><Eye size={12} /> Analisar visual</button>
             <button type="button" className={workMode === 'visual' ? 'work-mode-selector__option work-mode-selector__option--active' : 'work-mode-selector__option'} aria-pressed={workMode === 'visual'} disabled={sending || freeMode} title={freeMode ? 'Mudar visual está disponível no modo Projeto.' : undefined} onClick={() => { setVisualSupportDismissed(false); onWorkModeChange?.('visual'); }}><Palette size={12} /> Mudar visual</button>
          </div>
          <div className="model-picker"><span className="model-picker__label">MODELO DA CONVERSA</span><ModelPicker providers={providers} selectedModel={selectedModel} freeMode={freeMode} onSelectModel={onSelectModel} />{selectedModel && (() => { const variants = Object.keys(selectedCatalogModel?.variants ?? {}); return variants.length ? <select aria-label="Variante do modelo" value={selectedModel.variant ?? ''} onChange={(event) => onSelectModel({ ...selectedModel, variant: event.target.value || undefined })}><option value="">Variante padrão</option>{variants.map((variant) => <option key={variant} value={variant}>{variant}</option>)}</select> : null; })()}</div>
         </div>
        <div
          className="composer__resize-handle"
          role="separator"
          aria-label="Ajustar altura da área de escrita"
          aria-orientation="horizontal"
          aria-controls="chat-message-draft"
          aria-valuemin={draftHeightMin}
          aria-valuemax={draftHeightMax}
          aria-valuenow={Math.min(draftHeight, draftHeightMax)}
          aria-valuetext={`${Math.min(draftHeight, draftHeightMax)} pixels de altura`}
          tabIndex={0}
          onPointerDown={(event) => {
            event.preventDefault();
            event.currentTarget.setPointerCapture?.(event.pointerId);
            draftResizeStart.current = { pointerId: event.pointerId, clientY: event.clientY, height: draftHeight };
          }}
          onPointerMove={(event) => {
            const start = draftResizeStart.current;
            if (!start || start.pointerId !== event.pointerId) return;
            const nextHeight = start.height + start.clientY - event.clientY;
            setDraftHeight(Math.max(draftHeightMin, Math.min(draftHeightMax, nextHeight)));
          }}
          onPointerUp={() => { draftResizeStart.current = null; }}
          onPointerCancel={() => { draftResizeStart.current = null; }}
          onLostPointerCapture={() => { draftResizeStart.current = null; }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown' || event.key === 'Home' || event.key === 'End') {
              event.preventDefault();
              setDraftHeight((height) => {
                if (event.key === 'Home') return draftHeightMin;
                if (event.key === 'End') return draftHeightMax;
                const change = event.key === 'ArrowUp' ? 20 : -20;
                return Math.max(draftHeightMin, Math.min(draftHeightMax, height + change));
              });
            }
          }}
          >
           <span aria-hidden="true" />
         </div>
         {workMode !== 'visual' && (workMode !== 'visual_analysis' || attachmentMode === 'simple') && activeSimpleAttachments.length > 0 && <div className="composer__attachments" aria-label="Miniaturas dos anexos selecionados">
           {activeSimpleAttachments.map((attachment, index) => <div className="composer__attachment-item" key={attachment.id}>{renderAttachmentCard(attachment, {
             index,
             count: activeSimpleAttachments.length,
             onMove: (direction) => updateActiveSimpleAttachments((current) => reorderItem(current, index, direction)),
           })}</div>)}
         </div>}
         <div className="composer__input">
           <textarea id="chat-message-draft" value={draft} onChange={(event) => setDraft(event.currentTarget.value)} onPaste={onPaste} placeholder={connected ? 'Escreva para Normandy…' : freeMode ? 'Conecte um provedor pessoal para enviar mensagens' : 'Conecte ao OpenCode para enviar mensagens'} disabled={!connected || sending} rows={4} style={{ height: `${Math.min(draftHeight, draftHeightMax)}px` }} onKeyDown={(event) => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); event.currentTarget.form?.requestSubmit(); } }} aria-label="Mensagem" />
           {workMode === 'general' && <button type="button" className="composer__attachment-button" aria-label="Adicionar anexo" title="Adicionar anexo" disabled={sending || attachmentBusy} onClick={() => { clearActiveVisualAnalysis(); setAttachmentError(null); simpleFileInputRef.current?.click(); }}><Paperclip size={16} /></button>}
         </div>
          <div className="composer__footer"><span>{operationElsewhere ? 'Outra sessão deste worktree está em execução' : sending ? 'Acompanhe o estado em Atividades' : freeMode && !selectedModel ? 'Selecione um modelo pessoal' : freeMode && !selectedCatalogModel ? 'Modelo não configurado no perfil pessoal' : connected ? 'Ctrl + Enter para enviar' : freeMode ? 'Aguardando conexão pessoal' : 'Aguardando conexão local'}</span><div className="composer__footer-actions">{canPrepareContinuation && workMode !== 'visual' && <button className="secondary-button" type="button" disabled={continuationBusy || sending || operationElsewhere} onClick={() => void prepareContinuation()}><RotateCcw size={13} />{continuationBusy ? 'Verificando…' : 'Preparar continuação'}</button>}{onOpenLogs && <button className="composer__logs-button" type="button" aria-label="Abrir Logs / Terminal" title={logsRefreshedAt ? `Logs / Terminal · Atualizado ${new Date(logsRefreshedAt).toLocaleTimeString('pt-BR')}` : 'Logs / Terminal · aguardando atualização'} data-last-refresh={logsRefreshedAt === null ? '' : String(logsRefreshedAt)} onClick={onOpenLogs}><Terminal size={15} /></button>}{canCancel ? <button className="cancel-button" type="button" onClick={() => void onCancel()} aria-label="Cancelar execução" title="Cancelar execução"><Square size={14} /></button> : <button className="send-button" type="submit" disabled={!connected || operationElsewhere || (freeMode && (!selectedModel || !selectedCatalogModel)) || (!draft.trim() && outgoingSourceAttachments.length === 0 && !activeVisualAnalysis) || sending || attachmentBusy || (workMode === 'visual_analysis' && attachmentMode === 'compare' && (!currentImage || !targetImage)) || (outgoingSourceAttachments.length > 0 && !modelAttachmentCompatible)} aria-label="Enviar mensagem"><ArrowUp size={19} /></button>}</div></div>
       </form>
       </>}
       {freeMode && personalAssetsOpen && <div className="asset-preview-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setPersonalAssetsOpen(false); }}>
        <section className="personal-assets-dialog" role="dialog" aria-modal="true" aria-label="Biblioteca de Assets pessoais">
          <header><strong>Biblioteca de Assets pessoais</strong><button type="button" className="icon-button" aria-label="Fechar Assets pessoais" onClick={() => setPersonalAssetsOpen(false)}><X size={16} /></button></header>
          <Suspense fallback={<p role="status">Carregando Assets…</p>}><LazyProjectAssetsSection directory="personal" personal nativeAvailable={isTauri()} defaultExpanded /></Suspense>
        </section>
      </div>}
      {previewAttachment && <div className="attachment-lightbox" role="dialog" aria-modal="true" aria-label={`Visualização de ${previewAttachment.filename}`} onClick={() => setPreviewAttachment(null)}><button type="button" className="icon-button" onClick={() => setPreviewAttachment(null)} aria-label="Fechar visualização"><X size={17} /></button><img src={previewAttachment.dataUrl} alt={previewAttachment.filename} /><span>{previewAttachment.referenceLabel ? `${attachmentRoleLabel(previewAttachment.role) ?? 'REFERÊNCIA VISUAL'} · ${previewAttachment.referenceLabel}` : attachmentRoleLabel(previewAttachment.role) ?? previewAttachment.filename}</span></div>}
      {reportOpen && <ReportDialog onClose={() => setReportOpen(false)} visualTestMode={demoLabel !== null} />}
    </section>
  );
}

export const ChatPanel = memo(function ChatPanel(props: Props) {
  const workspaceSection = useContext(WorkspaceSectionContext);
  if (workspaceSection?.section === 'models3d') {
    const selectedProvider = props.selectedModel
      ? props.providers.find((provider) => provider.id === props.selectedModel?.providerID)
      : undefined;
    const selectedCatalogModel = selectedProvider?.models?.[props.selectedModel?.modelID ?? ''];
    return <Suspense fallback={<div role="status">Carregando workspace 3D…</div>}><LazyModel3DWorkspace
      projectDirectory={props.freeMode ? '' : props.assetDirectory ?? ''}
      nativeAvailable={isTauri()}
      personalMode={props.freeMode}
      connection={props.connection}
      connectedProviders={props.connectedProviders ?? []}
      selectedModel={props.selectedModel}
      selectedModelConfigured={Boolean(selectedCatalogModel)}
      selectedModelSupportsTextInput={Boolean(props.selectedModel && modelSupportsAttachments(props.selectedModel.providerID, props.selectedModel.modelID, props.providers, false))}
      selectedModelSupportsTextOutput={Boolean(props.selectedModel && modelSupportsTextOutput(props.selectedModel.providerID, props.selectedModel.modelID, props.providers))}
      selectedVariantConfigured={!props.selectedModel?.variant || Object.prototype.hasOwnProperty.call(selectedCatalogModel?.variants ?? {}, props.selectedModel.variant)}
      onConfigureProfile={() => workspaceSection.navigate('settings')}
      onDedicatedSessionCreated={props.onDedicatedSessionCreated}
    /></Suspense>;
  }
  if (workspaceSection && workspaceSection.section !== 'chat') return null;
  return <ChatPanelActive {...props} />;
});
