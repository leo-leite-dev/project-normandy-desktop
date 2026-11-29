import { Check, ChevronDown, ExternalLink, Folder, GitBranch, GitPullRequest, LoaderCircle, Play, RefreshCw, Square, Wifi, X } from 'lucide-react';
import { listen } from '@tauri-apps/api/event';
import { open } from '@tauri-apps/plugin-dialog';
import { useCallback, useEffect, useRef, useState } from 'react';
import { RegisteredProjectServersInspector } from './RegisteredProjectServersInspector';
import type { FinishStagePlan, FinishStageProgress, ProjectDevScript, ProjectDevServerInfo, ProjectExecutableInfo, ProjectLocalhostCandidate, ProjectRuntimeMode, ProjectRuntimePreference, ProjectWorktree, ProjectWorktreeSnapshot } from '../types';
import { PROJECT_WORKTREE_SWITCH_LOCK_EVENT, clearProjectLocalhostDraft, clearProjectLocalhostSelection, currentLoopbackOrigin, normalizedDirectory, parseFinishStageProgress, projectEnvironment, projectLocalhostDraftFor, projectLocalhostSelectionFor, projectWorktreeSwitchIsLocked, rememberProjectLocalhostDraft, rememberProjectLocalhostSelection, requestProjectWorktreeSelection, setProjectFinishStageRunning } from '../services/project-environment';

interface Props {
  activeDirectory: string;
  nativeAvailable: boolean;
  finishStageBlocked?: boolean;
  compact?: boolean;
  allowWorktreeSelection?: boolean;
  strictWorktreeServer?: boolean;
  summaryOnly?: boolean;
  runtimeControl?: WorkspaceRuntimeControl;
  onRepositoryRootChanged: (activeDirectory: string, repositoryRoot: string) => void;
}

export interface WorkspaceRuntimeControl {
  kind: 'web' | 'exe' | 'hybrid' | 'unknown';
  requiresRuntimeChoice: boolean;
  preference: ProjectRuntimePreference;
  executableCandidates: string[];
  executableScanError: string | null;
  onPreferenceChange: (preference: ProjectRuntimePreference, confirmRuntimeMode?: boolean) => void;
  onWebServerStatusChange: (server: ProjectDevServerInfo) => void;
}

function worktreeStatus(worktree: ProjectWorktree): string {
  if (worktree.prunable) return 'Indisponível no disco';
  if (!worktree.projectDirectoryAvailable) return 'Subpasta ausente nesta worktree';
  if (worktree.locked) return 'Bloqueada por Git';
  if (worktree.dirty) return `${worktree.changedFiles} alterações locais`;
  return 'Sem alterações locais';
}

function worktreeStatusShort(worktree: ProjectWorktree): string {
  if (worktree.prunable) return 'indisponível';
  if (!worktree.projectDirectoryAvailable) return 'subpasta ausente';
  if (worktree.locked) return 'bloqueada';
  if (worktree.dirty) return `${worktree.changedFiles} alterações`;
  return 'sem alterações';
}

function serverStateLabel(server: ProjectDevServerInfo | null): string {
  if (!server || server.state === 'stopped') return 'Servidor parado';
  if (server.state === 'starting') return server.verifiedForWorktree ? 'Iniciando · aguardando localhost' : 'Iniciando · origem não verificada';
  if (server.state === 'running') return server.verifiedForWorktree ? 'Em execução · worktree verificada' : 'Em execução · origem não verificada';
  if (server.state === 'failed') return 'Falha ao iniciar';
  if (server.state === 'unavailable') return 'Estado indisponível · falha de comunicação';
  if (server.state === 'unassociated') return 'Frontend ativo · associação perdida';
  if (server.state === 'ambiguous') return 'Frontend ativo · entrada ambígua';
  return server.verifiedForWorktree ? 'Conectado · worktree verificada' : 'Conectado · origem não verificada';
}

function serverStateTitle(server: ProjectDevServerInfo | null): string {
  if (!server || server.state === 'stopped') return 'Nenhum servidor iniciado ou conectado pela Normandy.';
  if (server.state === 'starting') return server.verifiedForWorktree ? 'Servidor iniciado nesta worktree; aguardando resposta do localhost.' : 'Servidor iniciado, mas a origem na worktree não pôde ser verificada.';
  if (server.state === 'running') return server.verifiedForWorktree ? 'Servidor em execução iniciado nesta worktree.' : 'Servidor em execução com origem não verificada.';
  if (server.state === 'failed') return 'O script de desenvolvimento falhou ao iniciar.';
  if (server.state === 'unavailable') return server.error ?? 'A Normandy não conseguiu consultar o estado atual do localhost.';
  if (server.state === 'unassociated') return server.error ?? 'Um frontend responde, mas a associação com esta worktree não pôde ser confirmada.';
  if (server.state === 'ambiguous') return server.error ?? 'Mais de um frontend está associado; a entrada principal não foi escolhida automaticamente.';
  return server.verifiedForWorktree ? 'Conectado e verificado nesta worktree.' : 'Conectado, mas a origem na worktree não pôde ser verificada.';
}

function serverOriginLabel(server: ProjectDevServerInfo | null): string {
  if (!server) return 'Servidor local';
  if (server.scriptName) return 'Servidor gerenciado';
  if (server.state === 'unassociated') return 'Frontend sem vínculo';
  if (server.state === 'ambiguous') return 'Frontends ambíguos';
  return server.verifiedForWorktree ? 'Frontend detectado na worktree' : 'Conexão manual';
}

function pathTail(path: string): string {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

function isCurrentNormandyOrigin(url: string): boolean {
  try { return new URL(url).origin === window.location.origin; }
  catch { return false; }
}

function errorMessage(reason: unknown, fallback: string): string {
  if (reason instanceof Error) return reason.message;
  return typeof reason === 'string' && reason.trim() ? reason : fallback;
}

function urlPort(value: string): string {
  try {
    const url = new URL(value);
    return url.port || (url.protocol === 'https:' ? '443' : '80');
  } catch { return 'desconhecida'; }
}

export function ProjectEnvironmentSection({ activeDirectory, nativeAvailable, finishStageBlocked = false, compact = false, allowWorktreeSelection = true, strictWorktreeServer = false, summaryOnly = false, runtimeControl, onRepositoryRootChanged }: Props) {
  const [expanded, setExpanded] = useState(true);
  const [snapshot, setSnapshot] = useState<ProjectWorktreeSnapshot | null>(null);
  const [scripts, setScripts] = useState<ProjectDevScript[]>([]);
  const [candidates, setCandidates] = useState<ProjectLocalhostCandidate[]>([]);
  const [managedServer, setManagedServer] = useState<ProjectDevServerInfo | null>(null);
  const [manualServer, setManualServer] = useState<{ directory: string; info: ProjectDevServerInfo } | null>(null);
  const [urlDraft, setUrlDraft] = useState('');
  const [selectedScript, setSelectedScript] = useState('');
  const [selectedExecutablePath, setSelectedExecutablePath] = useState('');
  const [executable, setExecutable] = useState<ProjectExecutableInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [switchBusy, setSwitchBusy] = useState(false);
  const [operationInProgress, setOperationInProgress] = useState(projectWorktreeSwitchIsLocked);
  const [finishPlan, setFinishPlan] = useState<FinishStagePlan | null>(null);
  const [finishMessage, setFinishMessage] = useState('');
  const [finishSelected, setFinishSelected] = useState<string[]>([]);
  const [finishWorkflowAcknowledged, setFinishWorkflowAcknowledged] = useState(false);
  const [finishProgress, setFinishProgress] = useState<FinishStageProgress[]>([]);
  const [finishPlanBusy, setFinishPlanBusy] = useState(false);
  const [finishRunning, setFinishRunning] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);
  const serverActionInFlight = useRef(false);
  const serverStatusInFlight = useRef(new Set<string>());
  const currentDirectory = useRef(activeDirectory);
  currentDirectory.current = activeDirectory;
  const activeWorktree = snapshot?.worktrees.find((item) => item.current) ?? null;
  const selectedExecutableForRun = (runtimeControl?.preference.executablePath ?? selectedExecutablePath) || executable?.executablePath || '';
  const canChooseRuntimeMode = runtimeControl?.kind === 'hybrid'
    || (runtimeControl?.kind === 'web' && runtimeControl.preference.mode === 'exe');

  const refresh = useCallback(async () => {
    if (!nativeAvailable || !activeDirectory) {
      if (activeDirectory) onRepositoryRootChanged(activeDirectory, activeDirectory);
      setSnapshot(null); setScripts([]); setCandidates([]); setManagedServer(null);
      return;
    }
    const request = ++requestId.current;
    const requestedDirectory = activeDirectory;
    const isCurrentRequest = () => request === requestId.current && requestedDirectory === currentDirectory.current;
    setBusy(true); setError(null);
    const errors: string[] = [];
    let serverSelectionDirectory = activeDirectory;
    let savedManualSelection: ProjectDevServerInfo | null = null;
    let savedLocalhostDraft: string | null = null;
    try {
      try {
        const nextSnapshot = await projectEnvironment.worktrees(activeDirectory);
        if (!isCurrentRequest()) return;
        setSnapshot(nextSnapshot);
        serverSelectionDirectory = nextSnapshot.worktrees.find((worktree) => worktree.current)?.path ?? activeDirectory;
        const savedSelection = projectLocalhostSelectionFor(serverSelectionDirectory);
        savedManualSelection = savedSelection;
        savedLocalhostDraft = projectLocalhostDraftFor(serverSelectionDirectory);
        onRepositoryRootChanged(activeDirectory, nextSnapshot.repositoryRoot);
      } catch (reason) {
        if (!isCurrentRequest()) return;
        setSnapshot(null);
        onRepositoryRootChanged(activeDirectory, activeDirectory);
        errors.push(errorMessage(reason, 'Não foi possível consultar o ambiente do projeto.'));
      }
      const [nextScripts, nextCandidates, nextServer, nextManualServer] = await Promise.allSettled([
        projectEnvironment.devScripts(activeDirectory),
        projectEnvironment.localhostCandidates(activeDirectory, currentLoopbackOrigin()),
        projectEnvironment.devServerStatus(activeDirectory, currentLoopbackOrigin()),
        savedManualSelection?.url
          ? projectEnvironment.connectLocalhost(activeDirectory, savedManualSelection.url)
          : Promise.resolve(null),
      ]);
      if (!isCurrentRequest()) return;
      if (nextScripts.status === 'fulfilled') setScripts(nextScripts.value.scripts);
      else errors.push(nextScripts.reason instanceof Error ? nextScripts.reason.message : 'Não foi possível detectar scripts de desenvolvimento.');
       const autoDetectedUrl = nextServer.status === 'fulfilled' && nextServer.value.verifiedForWorktree ? nextServer.value.url : null;
       if (nextCandidates.status === 'fulfilled') setCandidates(nextCandidates.value.filter((candidate) => !isCurrentNormandyOrigin(candidate.url) && candidate.url !== autoDetectedUrl));
      else errors.push(nextCandidates.reason instanceof Error ? nextCandidates.reason.message : 'Não foi possível detectar servidores localhost.');
        if (nextServer.status === 'fulfilled') {
          setManagedServer(nextServer.value);
          runtimeControl?.onWebServerStatusChange(nextServer.value);
        }
       else errors.push(nextServer.reason instanceof Error ? nextServer.reason.message : 'Não foi possível consultar o servidor gerenciado.');
        const restoredManual = nextManualServer.status === 'fulfilled' ? nextManualServer.value : null;
        if (savedManualSelection?.url && restoredManual?.url
          && (!strictWorktreeServer || restoredManual.verifiedForWorktree)
          && ['connected', 'running'].includes(restoredManual.state)
          && restoredManual.httpStatus !== null && restoredManual.httpStatus >= 200 && restoredManual.httpStatus < 300) {
          rememberProjectLocalhostSelection(serverSelectionDirectory, restoredManual);
          setManualServer({ directory: serverSelectionDirectory, info: restoredManual });
          setUrlDraft(restoredManual.url);
         } else if (savedManualSelection?.url) {
           const detail = nextManualServer.status === 'rejected'
             ? errorMessage(nextManualServer.reason, 'A conexão salva não respondeu como frontend.')
             : restoredManual?.error ?? 'A Normandy não confirmou a associação atual deste frontend à worktree.';
           const preservedSelection = restoredManual
             ? { ...restoredManual, state: restoredManual.verifiedForWorktree ? restoredManual.state : 'unassociated' as const, verifiedForWorktree: restoredManual.verifiedForWorktree }
             : { ...savedManualSelection, state: 'unavailable' as const, verifiedForWorktree: false, httpStatus: null, error: detail };
           setManualServer({ directory: serverSelectionDirectory, info: preservedSelection });
           setUrlDraft(savedManualSelection.url);
           errors.push(`A seleção salva foi preservada, mas não será tratada como conectada até a worktree ser confirmada novamente. ${detail}`);
        } else if (savedLocalhostDraft) {
         setUrlDraft(savedLocalhostDraft);
       } else if (nextServer.status === 'fulfilled' && nextServer.value.url && ['running', 'connected'].includes(nextServer.value.state) && nextServer.value.verifiedForWorktree && nextServer.value.httpStatus !== null && nextServer.value.httpStatus >= 200 && nextServer.value.httpStatus < 300) {
         setUrlDraft((current) => current.trim() ? current : nextServer.value.url ?? '');
       } else if (nextServer.status === 'fulfilled' && nextServer.value.url && nextServer.value.state === 'running' && nextServer.value.scriptName && nextServer.value.verifiedForWorktree && nextServer.value.httpStatus === 404) {
         setUrlDraft((current) => current.trim() ? current : nextServer.value.url ?? '');
       } else if (nextServer.status === 'fulfilled' && nextServer.value.url && nextServer.value.httpStatus === 404) {
         setUrlDraft((current) => current === nextServer.value.url ? '' : current);
       } else if (nextServer.status === 'fulfilled' && nextServer.value.url && ['failed', 'stopped'].includes(nextServer.value.state)) {
         setUrlDraft((current) => current === nextServer.value.url ? '' : current);
       }
      if (nextScripts.status === 'fulfilled') setSelectedScript((current) => nextScripts.value.scripts.some((item) => item.name === current) ? current : nextScripts.value.scripts[0]?.name ?? '');
       const nextExecutable = await projectEnvironment.executableStatus(serverSelectionDirectory).catch(() => null);
       if (nextExecutable) setExecutable(nextExecutable);
      if (errors.length > 0) setError(errors.join(' '));
    } finally {
      if (isCurrentRequest()) setBusy(false);
    }
  }, [activeDirectory, nativeAvailable, onRepositoryRootChanged, runtimeControl, strictWorktreeServer]);

  const refreshServer = useCallback(async () => {
    if (!nativeAvailable || !activeDirectory) return;
    const requestedDirectory = activeDirectory;
    const requestKey = normalizedDirectory(requestedDirectory);
    if (serverStatusInFlight.current.has(requestKey)) return;
    serverStatusInFlight.current.add(requestKey);
    try {
      const nextServer = await projectEnvironment.devServerStatus(activeDirectory, currentLoopbackOrigin());
      if (requestedDirectory !== currentDirectory.current) return;
      setManagedServer(nextServer);
      runtimeControl?.onWebServerStatusChange(nextServer);
      const selectionDirectory = activeWorktree?.path ?? activeDirectory;
      const selectedManual = projectLocalhostSelectionFor(selectionDirectory);
      if (selectedManual && (!strictWorktreeServer || selectedManual.verifiedForWorktree)) {
        setManualServer({ directory: selectionDirectory, info: selectedManual });
        setUrlDraft(selectedManual.url ?? '');
      } else if (selectedManual && strictWorktreeServer) {
        clearProjectLocalhostSelection(selectionDirectory);
        clearProjectLocalhostDraft(selectionDirectory);
        setManualServer(null);
        setUrlDraft('');
      } else if (projectLocalhostDraftFor(selectionDirectory)) {
        setUrlDraft(projectLocalhostDraftFor(selectionDirectory) ?? '');
      } else if (nextServer.url && ['running', 'connected'].includes(nextServer.state) && nextServer.verifiedForWorktree && nextServer.httpStatus !== null && nextServer.httpStatus >= 200 && nextServer.httpStatus < 300) {
        setUrlDraft((current) => current.trim() ? current : nextServer.url ?? '');
      } else if (nextServer.url && nextServer.state === 'running' && nextServer.scriptName && nextServer.verifiedForWorktree && nextServer.httpStatus === 404) {
        setUrlDraft((current) => current.trim() ? current : nextServer.url ?? '');
      } else if (nextServer.url && nextServer.httpStatus === 404) {
        setUrlDraft((current) => current === nextServer.url ? '' : current);
      } else if (nextServer.url && ['failed', 'stopped'].includes(nextServer.state)) {
        setUrlDraft((current) => current === nextServer.url ? '' : current);
      }
    } catch (reason) {
      if (requestedDirectory === currentDirectory.current) {
        setError(errorMessage(reason, 'Não foi possível atualizar o servidor local.'));
      }
    } finally {
      serverStatusInFlight.current.delete(requestKey);
    }
  }, [activeDirectory, activeWorktree?.path, nativeAvailable, runtimeControl, strictWorktreeServer]);

  useEffect(() => {
    setSnapshot(null); setScripts([]); setCandidates([]); setManagedServer(null);
    setManualServer(null); setUrlDraft(''); setSelectedScript(''); setError(null);
  }, [activeDirectory]);

  useEffect(() => {
    if (expanded) void refresh();
    else requestId.current += 1;
  }, [expanded, refresh]);

  useEffect(() => {
    if (!expanded || executable?.state !== 'running' || !activeWorktree?.path) return;
    const timer = window.setInterval(() => {
      void projectEnvironment.executableStatus(activeWorktree.path).then(setExecutable).catch((reason: unknown) => {
        setError(errorMessage(reason, 'Não foi possível acompanhar o executável.'));
      });
    }, 1_000);
    return () => window.clearInterval(timer);
  }, [expanded, executable?.state, activeWorktree?.path]);

  useEffect(() => {
    if (!expanded || !managedServer || !['starting', 'running'].includes(managedServer.state)) return;
    const interval = window.setInterval(() => void refreshServer(), 1_500);
    return () => window.clearInterval(interval);
  }, [expanded, managedServer?.state, refreshServer]);

  useEffect(() => {
    const listener = (event: Event) => setOperationInProgress((event as CustomEvent<boolean>).detail === true);
    window.addEventListener(PROJECT_WORKTREE_SWITCH_LOCK_EVENT, listener);
    return () => window.removeEventListener(PROJECT_WORKTREE_SWITCH_LOCK_EVENT, listener);
  }, []);

  const serverSelectionDirectory = activeWorktree?.path ?? activeDirectory;
  const worktreeCandidates = candidates.filter((candidate) => candidate.verifiedForWorktree);
  const otherCandidates = candidates.filter((candidate) => !candidate.verifiedForWorktree);
  const connectedServer = projectLocalhostSelectionFor(serverSelectionDirectory)
    ?? (manualServer?.directory === serverSelectionDirectory ? manualServer.info : null);
  const localhostDraft = projectLocalhostDraftFor(serverSelectionDirectory);
  const server = connectedServer ?? managedServer;
  const switchBlocked = operationInProgress || finishRunning || Boolean(managedServer?.scriptName && managedServer.state !== 'stopped');
  const rootIsWorktree = Boolean(snapshot && activeWorktree && normalizedDirectory(snapshot.repositoryRoot) === normalizedDirectory(activeWorktree.path));
  const canStopServer = Boolean(managedServer?.scriptName && managedServer.worktreePath === activeWorktree?.path && managedServer.state !== 'stopped');
  const verifiedFrontendAvailable = Boolean(managedServer?.verifiedForWorktree && !managedServer.scriptName && ['connected', 'running'].includes(managedServer.state));
  const canOpenLocal = Boolean(server?.url && server.state !== 'stopped' && (!strictWorktreeServer || server.verifiedForWorktree));
  const finalizationBlocked = finishStageBlocked || operationInProgress || finishRunning;
  const lastFinishResult = finishProgress[finishProgress.length - 1] ?? null;
  const worktreeBlockedReason = finishRunning
    ? 'Troca bloqueada enquanto Finalizar etapa está em andamento.'
    : operationInProgress
      ? 'Troca bloqueada enquanto uma tarefa ou prévia está ativa.'
      : managedServer?.scriptName && managedServer.state !== 'stopped'
        ? 'Troca bloqueada enquanto um servidor gerenciado pode continuar ativo. Pare-o explicitamente antes de trocar.'
        : switchBusy ? 'Aguarde a confirmação da troca de worktree.' : busy ? 'Aguarde a operação do ambiente terminar.' : null;
  const finishBlockedReason = !nativeAvailable
    ? 'Finalizar etapa está disponível somente na janela desktop.'
    : finishRunning
      ? 'Finalização já em andamento.'
      : finishStageBlocked || operationInProgress
        ? 'Finalização bloqueada enquanto uma tarefa ou prévia está ativa.'
        : finishPlanBusy ? 'Aguarde a revisão dos arquivos terminar.'
          : busy ? 'Aguarde a operação do ambiente terminar.'
            : !activeWorktree ? 'A worktree ativa ainda não foi identificada.' : null;

  useEffect(() => {
    setFinishPlan(null); setFinishMessage(''); setFinishSelected([]); setFinishWorkflowAcknowledged(false); setFinishProgress([]); setFinishError(null);
  }, [activeDirectory]);

  async function selectWorktree(nextDirectory: string) {
    if (!snapshot || switchBusy || switchBlocked) return;
    const next = snapshot.worktrees.find((item) => item.projectDirectory === nextDirectory);
    const current = activeWorktree;
    if (!next || !current || next.current || next.prunable || next.locked) return;
    if (operationInProgress) {
      setError('Aguarde o envio, a execução e a revisão da prévia atual antes de trocar de worktree.');
      return;
    }
    setSwitchBusy(true); setError(null);
    try {
      await requestProjectWorktreeSelection(next.projectDirectory);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível trocar de worktree.'));
    } finally { setSwitchBusy(false); }
  }

  async function connect(url: string) {
    setBusy(true); setError(null);
    try {
      const connected = await projectEnvironment.connectLocalhost(activeDirectory, url);
      const selectionDirectory = activeWorktree?.path ?? activeDirectory;
      if (strictWorktreeServer && (!connected.verifiedForWorktree || !connected.url
        || !['connected', 'running'].includes(connected.state)
        || connected.httpStatus === null || connected.httpStatus < 200 || connected.httpStatus >= 300)) {
        throw new Error('Conexão recusada: a Normandy não confirmou que esse frontend pertence à worktree selecionada.');
      }
      if (!connected.verifiedForWorktree) {
        const accepted = window.confirm(`O servidor respondeu HTTP ${connected.httpStatus}, mas a Normandy não consegue comprovar que foi iniciado nesta worktree. Conectar mesmo assim?`);
        if (!accepted) { clearProjectLocalhostDraft(selectionDirectory); return; }
      }
      rememberProjectLocalhostSelection(selectionDirectory, connected);
      clearProjectLocalhostDraft(selectionDirectory);
      setManualServer({ directory: selectionDirectory, info: connected });
      setUrlDraft(connected.url ?? url);
      runtimeControl?.onWebServerStatusChange(connected);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível conectar ao localhost.'));
    } finally { setBusy(false); }
  }

  async function startServer() {
    if (serverActionInFlight.current || !selectedScript || !activeDirectory
      || ['starting', 'running'].includes(managedServer?.state ?? '')) return;
    serverActionInFlight.current = true;
    setBusy(true); setError(null);
    try {
      const started = await projectEnvironment.startDevServer(activeDirectory, selectedScript, currentLoopbackOrigin());
      if (started.scriptName) {
        clearProjectLocalhostSelection(activeWorktree?.path ?? activeDirectory);
        clearProjectLocalhostDraft(activeWorktree?.path ?? activeDirectory);
        setManualServer(null);
      }
      setManagedServer(started);
      runtimeControl?.onWebServerStatusChange(started);
      if (started.url) setUrlDraft(started.url);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível iniciar o script de desenvolvimento.'));
    } finally { serverActionInFlight.current = false; setBusy(false); }
  }

  async function stopServer() {
    if (serverActionInFlight.current || !activeDirectory) return;
    serverActionInFlight.current = true;
    setBusy(true); setError(null);
    try {
      await projectEnvironment.stopDevServer(activeDirectory);
      const stopped = await projectEnvironment.devServerStatus(activeDirectory);
      setManagedServer(stopped);
      runtimeControl?.onWebServerStatusChange(stopped);
    } catch (reason) {
      setError(errorMessage(reason, 'Não foi possível encerrar o servidor iniciado pela Normandy.'));
    } finally { serverActionInFlight.current = false; setBusy(false); }
  }

  async function chooseExecutable() {
    try {
      const selected = await open({ multiple: false, title: 'Selecionar executável Windows da worktree', filters: [{ name: 'Executável Windows', extensions: ['exe'] }] });
      if (typeof selected === 'string') {
        setSelectedExecutablePath(selected);
        runtimeControl?.onPreferenceChange({ ...runtimeControl.preference, executablePath: selected });
      }
    } catch (reason) { setError(errorMessage(reason, 'Não foi possível selecionar o executável.')); }
  }

  async function startExecutable() {
    if (!activeWorktree || !selectedExecutablePath || executable?.state === 'running') return;
    setBusy(true); setError(null);
    try { setExecutable(await projectEnvironment.startExecutable(activeWorktree.path, selectedExecutablePath)); }
    catch (reason) { setError(errorMessage(reason, 'Não foi possível abrir o executável selecionado.')); }
    finally { setBusy(false); }
  }

  async function stopExecutable() {
    if (!activeWorktree) return;
    setBusy(true); setError(null);
    try { setExecutable(await projectEnvironment.stopExecutable(activeWorktree.path)); }
    catch (reason) { setError(errorMessage(reason, 'Não foi possível encerrar o executável.')); }
    finally { setBusy(false); }
  }

  async function openLocal() {
    if (!server?.url) return;
    setBusy(true); setError(null);
    try { await projectEnvironment.openLocalhost(server.url); }
    catch (reason) { setError(errorMessage(reason, 'Não foi possível abrir o localhost no navegador.')); }
    finally { setBusy(false); }
  }

  async function prepareFinishStage() {
    if (!nativeAvailable || !activeWorktree || finalizationBlocked || finishPlanBusy || finishRunning) return;
    setFinishPlanBusy(true); setFinishError(null); setFinishProgress([]);
    try {
      const plan = await projectEnvironment.finishStagePlan(activeDirectory);
      setFinishPlan(plan);
      setFinishMessage(plan.proposedMessage);
      setFinishSelected(plan.files.filter((file) => file.includedByDefault).map((file) => file.path));
      setFinishWorkflowAcknowledged(false);
    } catch (reason) {
      setFinishError(reason instanceof Error ? reason.message : 'Não foi possível revisar a etapa.');
    } finally { setFinishPlanBusy(false); }
  }

  function closeFinishStage() {
    if (finishRunning) return;
    setFinishPlan(null); setFinishError(null);
  }

  async function confirmFinishStage() {
    if (!finishPlan || finishPlan.blockers.length || !finishSelected.length || !finishWorkflowAcknowledged || finalizationBlocked || finishRunning) return;
    setFinishRunning(true); setFinishError(null); setFinishProgress([]);
    setProjectFinishStageRunning(true);
    let unlisten: (() => void) | undefined;
    try {
      unlisten = await listen<unknown>('project-finish-stage-progress', ({ payload }) => {
        try {
          const event = parseFinishStageProgress(payload);
          if (event.runId !== finishPlan.planId) return;
          setFinishProgress((current) => [...current.filter((item) => item.stage !== event.stage), event]);
        } catch { /* Ignora eventos nativos malformados; o comando ainda retorna seu estado final. */ }
      });
      await projectEnvironment.finishStageRun(finishPlan.planId, finishMessage, finishSelected, finishWorkflowAcknowledged);
      setFinishProgress((current) => current.some((item) => item.stage === 'merge' && item.state === 'completed')
        ? current
        : [...current, { runId: finishPlan.planId, stage: 'finished', state: 'completed', detail: 'Pull Request mesclado com sucesso.', completed: 6, total: 6 }]);
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : 'A finalização foi interrompida.';
      setFinishError(message);
      setFinishProgress((current) => current.some((item) => item.state === 'failed') ? current : [...current, { runId: finishPlan.planId, stage: 'stopped', state: 'failed', detail: message, completed: current.filter((item) => item.state === 'completed').length, total: 6 }]);
    } finally {
      unlisten?.();
      setProjectFinishStageRunning(false);
      setFinishRunning(false);
    }
  }

  return <section className={`project-environment${compact ? ' project-environment--compact' : ''}`} aria-label="Servidor / Worktree">
    <header className="project-environment__header">
      <button type="button" className="project-environment__toggle" aria-expanded={expanded} onClick={() => setExpanded((value) => !value)}>
        <GitBranch size={14} /><strong>Servidor / Worktree</strong><small>{activeWorktree ? (activeWorktree.branch ?? 'HEAD destacado') : 'worktrees / localhost'}</small><ChevronDown size={13} className={expanded ? 'project-environment__chevron project-environment__chevron--open' : 'project-environment__chevron'} />
      </button>
      <button type="button" className="icon-button" aria-label="Atualizar Servidor / Worktree" title="Atualizar" disabled={!nativeAvailable || busy} onClick={() => void refresh()}><RefreshCw size={13} /></button>
    </header>
    {expanded && <div className="project-environment__body">
      {error && <p className="project-environment__error" role="alert">{error}</p>}
      {!nativeAvailable && <p className="project-environment__muted">Disponível na janela desktop.</p>}
      {nativeAvailable && !activeDirectory && <p className="project-environment__muted">Selecione um projeto.</p>}
      {nativeAvailable && !!activeDirectory && busy && !snapshot && !error && <p className="project-environment__muted"><LoaderCircle size={12} className="spin" /> Consultando…</p>}
      {nativeAvailable && !!activeDirectory && !busy && !snapshot && !error && <p className="project-environment__muted">Ambiente ainda não consultado; use Atualizar.</p>}
      {snapshot && <div className="project-environment__block">
        <div className="project-environment__section-title"><Folder size={12} /><strong>Projeto principal</strong><span className="project-environment__chip">{rootIsWorktree ? 'raiz + worktree' : 'raiz do repositório'}</span></div>
        <code className="project-environment__path" title={snapshot.repositoryRoot}>{snapshot.repositoryRoot}</code>
        {activeWorktree
          ? rootIsWorktree
            ? <small className="project-environment__muted" title="A pasta principal é também a worktree em uso; Assets do Projeto e OpenCode usam esta pasta.">Assets e OpenCode usam esta pasta.</small>
            : <small className="project-environment__muted" title="A biblioteca Assets do Projeto fica na raiz do repositório; o OpenCode executa na worktree de desenvolvimento abaixo.">Assets usam a raiz; OpenCode usa a worktree.</small>
          : <small className="project-environment__error">O Git não identificou a worktree ativa deste projeto.</small>}
      </div>}
      {snapshot && activeWorktree && <div className="project-environment__block">
        <div className="project-environment__section-title">
          <GitBranch size={12} /><strong>Worktree ativa</strong>
          <span className="project-environment__chip project-environment__chip--branch" title={activeWorktree.path}>{activeWorktree.branch ?? 'HEAD destacado'}</span>
          <span className={`project-environment__chip ${activeWorktree.prunable || activeWorktree.locked || activeWorktree.dirty || !activeWorktree.projectDirectoryAvailable ? 'project-environment__chip--dirty' : 'project-environment__chip--clean'}`} title={worktreeStatus(activeWorktree)}>{worktreeStatusShort(activeWorktree)}</span>
        </div>
        {!rootIsWorktree && <code className="project-environment__path" title={activeWorktree.path}>{activeWorktree.path}</code>}
        {allowWorktreeSelection && <label className="project-environment__field">Worktree
          <span className="project-environment__disabled-tooltip project-environment__disabled-tooltip--block" tabIndex={worktreeBlockedReason ? 0 : undefined} role={worktreeBlockedReason ? 'note' : undefined} aria-label={worktreeBlockedReason ?? undefined} title={worktreeBlockedReason ?? undefined} data-tooltip={worktreeBlockedReason ?? undefined}>
          <select aria-label="Selecionar worktree" value={activeWorktree.projectDirectory} disabled={switchBlocked || switchBusy || busy} title={worktreeBlockedReason ?? undefined} onChange={(event) => void selectWorktree(event.currentTarget.value)}>
          {snapshot.worktrees.map((worktree) => {
            const isRepositoryRoot = normalizedDirectory(worktree.path) === normalizedDirectory(snapshot.repositoryRoot);
            return <option key={worktree.path} value={worktree.projectDirectory} title={`${worktree.path} · ${worktreeStatus(worktree)}`} disabled={worktree.prunable || worktree.locked || !worktree.projectDirectoryAvailable}>
               {isRepositoryRoot && worktree.branch === 'main' ? 'main' : `${worktree.branch ?? 'HEAD destacado'} · ${pathTail(worktree.path)} · ${worktreeStatusShort(worktree)}`}
            </option>;
          })}
          </select>
          </span>
        </label>}
        {!summaryOnly && <div className="project-environment__actions">
          <span className="project-environment__disabled-tooltip project-environment__disabled-tooltip--inline" tabIndex={finishBlockedReason ? 0 : undefined} role={finishBlockedReason ? 'note' : undefined} aria-label={finishBlockedReason ?? undefined} title={finishBlockedReason ?? undefined} data-tooltip={finishBlockedReason ?? undefined}>
          <button type="button" className="secondary-button project-environment__finish" disabled={!nativeAvailable || busy || finishPlanBusy || finishRunning || finalizationBlocked || !activeWorktree} title={finishBlockedReason ?? 'Revisar arquivos, commit e Pull Request antes de confirmar.'} onClick={() => void prepareFinishStage()}>
            {finishPlanBusy || finishRunning ? <LoaderCircle size={12} className="spin" /> : <GitPullRequest size={12} />}
            {finishPlanBusy ? 'Revisando…' : finishRunning ? 'Finalizando…' : 'Finalizar etapa'}
          </button>
          </span>
          {finishError && !finishPlan && <small className="project-environment__error" role="alert">{finishError}</small>}
          {!finishPlan && lastFinishResult && <small className={lastFinishResult.state === 'failed' ? 'finish-stage-result finish-stage-result--failed' : 'finish-stage-result'} role="status">{lastFinishResult.detail}</small>}
        </div>}
      </div>}
      {activeWorktree && (!summaryOnly || runtimeControl) && <div className="project-environment__block project-environment__executable">
        <div className="project-environment__section-title"><Play size={12} /><strong>Executável Windows · processo local</strong>{runtimeControl && <span className="project-environment__chip" title="Tipo de runtime detectado">{runtimeControl.kind === 'hybrid' ? 'Web + EXE' : runtimeControl.kind === 'web' ? 'Web' : runtimeControl.kind === 'exe' ? 'Windows EXE' : 'Runtime não detectado'}</span>}<span className={`project-environment__chip project-environment__chip--${executable?.state ?? 'stopped'}`} role="status">{executable?.state === 'running' ? `Em execução · PID ${executable.processId}` : executable?.state === 'unavailable' ? 'Estado indisponível' : 'Parado'}</span></div>
        {canChooseRuntimeMode && runtimeControl && <label className="project-environment__field">Ao clicar no botão Conectar do card
          <select aria-label="Destino do botão de conexão" value={runtimeControl.requiresRuntimeChoice ? '' : runtimeControl.preference.mode} disabled={busy || executable?.state === 'running'} onChange={(event) => {
            if (event.currentTarget.value !== 'web' && event.currentTarget.value !== 'exe') return;
            const mode = event.currentTarget.value as ProjectRuntimeMode;
            runtimeControl.onPreferenceChange({ ...runtimeControl.preference, mode }, true);
          }}>
            {runtimeControl.requiresRuntimeChoice && <option value="" disabled>Escolha Web ou EXE</option>}
            <option value="web">Web · conectar/iniciar servidor</option>
            <option value="exe">Windows EXE · abrir executável</option>
          </select>
        </label>}
        <small className="project-environment__muted">Executa somente após ação explícita no botão do card. O EXE não publica uma URL localhost.</small>
        {selectedExecutableForRun && <code className="project-environment__path" title={selectedExecutableForRun}>{selectedExecutableForRun}</code>}
        {executable?.error && <small className="project-environment__error">{executable.error}</small>}
        {executable?.exitCode !== null && executable?.exitCode !== undefined && <small className="project-environment__muted">Processo encerrado · código {executable.exitCode}</small>}
        {runtimeControl?.executableScanError && <small className="project-environment__error" role="alert">{runtimeControl.executableScanError} Selecione manualmente um `.exe` regular dentro da worktree.</small>}
        {runtimeControl && runtimeControl.executableCandidates.length === 0 && !runtimeControl.preference.executablePath && !runtimeControl.executableScanError
          && <small className="project-environment__muted" role="status">Nenhum `.exe` foi encontrado automaticamente. Selecione-o manualmente para habilitar o botão do card.</small>}
        {runtimeControl && runtimeControl.executableCandidates.length > 0
          ? <label className="project-environment__field">Executável da worktree
            <select aria-label="Executável Windows" value={runtimeControl.preference.executablePath ?? ''} disabled={busy || executable?.state === 'running'} onChange={(event) => {
              runtimeControl.onPreferenceChange({ ...runtimeControl.preference, executablePath: event.currentTarget.value || null });
            }}>
              <option value="">{runtimeControl.executableCandidates.length > 1 ? 'Selecione antes de abrir' : 'Nenhum selecionado'}</option>
              {runtimeControl.preference.executablePath && !runtimeControl.executableCandidates.includes(runtimeControl.preference.executablePath)
                && <option value={runtimeControl.preference.executablePath}>{pathTail(runtimeControl.preference.executablePath)} · salvo</option>}
              {runtimeControl.executableCandidates.map((candidate) => <option key={candidate} value={candidate}>{pathTail(candidate)}</option>)}
            </select>
          </label>
          : <div className="project-environment__row"><input aria-label="Executável Windows" value={selectedExecutableForRun} readOnly placeholder="Selecione um .exe desta worktree" /><button type="button" className="secondary-button" onClick={() => void chooseExecutable()} disabled={busy || !nativeAvailable || executable?.state === 'running'}><Folder size={12} /> Selecionar .exe</button></div>}
        {runtimeControl && <button type="button" className="secondary-button" onClick={() => void chooseExecutable()} disabled={busy || !nativeAvailable || executable?.state === 'running'}><Folder size={12} /> Procurar outro .exe…</button>}
        {runtimeControl?.kind === 'exe' && !runtimeControl.preference.executablePath && runtimeControl.executableCandidates.length > 1 && <small className="project-environment__error" role="status">Há vários executáveis. Selecione um antes de abrir pelo botão do card.</small>}
        <div className="project-environment__actions">{!summaryOnly && <button type="button" className="secondary-button" onClick={() => void startExecutable()} disabled={busy || !selectedExecutableForRun || executable?.state === 'running'}><Play size={12} /> Abrir executável</button>}{executable?.state === 'running' && <button type="button" className="secondary-button" onClick={() => void stopExecutable()} disabled={busy}><Square size={12} /> Encerrar</button>}</div>
      </div>}
      {!summaryOnly && <div className="project-environment__block">
        <div className="project-environment__section-title">
          <Wifi size={12} /><strong>Servidor do projeto · frontend localhost</strong>
          <span className={`project-environment__chip project-environment__chip--${server?.state ?? 'stopped'}`} role="status" title={serverStateTitle(server)}>
            {connectedServer ? 'Selecionado manualmente · ' : `${serverOriginLabel(server)} · `}{serverStateLabel(server)}{server?.url ? ` · :${urlPort(server.url)}` : ''}
          </span>
          {(server?.httpStatus ?? null) !== null && <small className="project-environment__muted">HTTP {server?.httpStatus}</small>}
        </div>
        {server?.error && <small className="project-environment__error">{server.error}</small>}
        {!summaryOnly && server?.logs && <details className="project-environment__logs"><summary>Saída do processo</summary><pre>{server.logs}</pre></details>}
        {!summaryOnly && connectedServer && managedServer?.url && managedServer.url !== connectedServer.url && <details className="project-environment__managed-diagnostics">
          <summary>Diagnóstico técnico · servidor gerenciado · :{urlPort(managedServer.url)} · {serverStateLabel(managedServer)}</summary>
          <small className={managedServer.state === 'failed' ? 'project-environment__error' : 'project-environment__muted'} role="status">
            Servidor gerenciado · {serverStateLabel(managedServer)} · :{urlPort(managedServer.url)}{managedServer.httpStatus !== null ? ` · HTTP ${managedServer.httpStatus}` : ''}{managedServer.error ? ` · ${managedServer.error}` : ''}
          </small>
        </details>}
        <div className="project-environment__row">
          <input aria-label="URL localhost" value={urlDraft} onChange={(event) => { setUrlDraft(event.target.value); rememberProjectLocalhostDraft(serverSelectionDirectory, event.target.value); }} placeholder="http://localhost:porta" disabled={busy || !nativeAvailable || !activeDirectory} />
          <button type="button" className="secondary-button" disabled={busy || !nativeAvailable || !activeDirectory || !urlDraft.trim()} onClick={() => void connect(urlDraft)}><Wifi size={12} /> Conectar</button>
        </div>
        {!summaryOnly && localhostDraft && <small className="project-environment__muted" role="status">URL informada; Mudar visual validará e usará esta origem no próximo envio.</small>}
        {worktreeCandidates.length > 0 && <div className="project-environment__candidates">
          <small>Frontends vinculados a esta worktree:</small>
          {worktreeCandidates.map((candidate) => <button type="button" key={candidate.url} disabled={busy} title={`HTTP ${candidate.httpStatus} · processo associado à worktree`} onClick={() => { setUrlDraft(candidate.url); void connect(candidate.url); }}>{candidate.url} · HTTP {candidate.httpStatus}</button>)}
        </div>}
        {!strictWorktreeServer && otherCandidates.length > 0 && <details className="project-environment__candidates project-environment__other-candidates">
          <summary>Outros frontends locais — origem fora desta worktree ou não identificada ({otherCandidates.length})</summary>
          <small>Estes servidores não são atribuídos ao projeto atual. Confirme a origem antes de conectar.</small>
          {otherCandidates.map((candidate) => <button type="button" key={candidate.url} disabled={busy} title={`HTTP ${candidate.httpStatus} · origem não associada à worktree atual`} onClick={() => { setUrlDraft(candidate.url); void connect(candidate.url); }}>{candidate.url} · HTTP {candidate.httpStatus}</button>)}
        </details>}
        {!summaryOnly && strictWorktreeServer && <small className="project-environment__muted" role="note">OpenCode atende agente, sessões e modelos (indicador na barra superior). Esta seção trata apenas do servidor frontend local da worktree.</small>}
        {strictWorktreeServer && otherCandidates.length > 0 && <small className="project-environment__muted" role="status">{otherCandidates.length} frontend(s) locais não foram associados a esta worktree e não podem ser conectados por este card.</small>}
        {scripts.length > 0 && <div className="project-environment__start">
          <label className="project-environment__field">Script
            <select aria-label="Script de desenvolvimento" value={selectedScript} onChange={(event) => setSelectedScript(event.target.value)} disabled={busy || !nativeAvailable || !activeDirectory || ['starting', 'running'].includes(managedServer?.state ?? '')}>
              {scripts.map((script) => <option key={script.name} value={script.name} title={script.packageDirectory}>{script.name} · {script.packageManager}</option>)}
            </select>
          </label>
          <small className="project-environment__muted" title="O script é executado na worktree ativa; nenhuma dependência é instalada e nenhuma configuração é alterada.">Executa na worktree ativa · sem instalar dependências.</small>
        </div>}
        {(scripts.length > 0 || canStopServer || canOpenLocal) && <div className="project-environment__actions">
            {scripts.length > 0 && <button type="button" className="secondary-button" disabled={busy || !selectedScript || verifiedFrontendAvailable || candidates.some((candidate) => candidate.verifiedForWorktree) || ['starting', 'running', 'unavailable', 'unassociated', 'ambiguous'].includes(managedServer?.state ?? '')} title="Executa o script dev/start/serve declarado pelo projeto e respeita sua configuração normal de porta; não instala dependências." onClick={() => void startServer()}><Play size={12} /> Iniciar servidor</button>}
          {canStopServer && <button type="button" className="secondary-button" disabled={busy} onClick={() => void stopServer()}><Square size={12} /> Parar servidor</button>}
          {canOpenLocal && <button type="button" className="secondary-button" disabled={busy || server?.state === 'starting' || (server?.httpStatus ?? null) === null || (server?.httpStatus ?? 0) < 200 || (server?.httpStatus ?? 0) >= 300} onClick={() => void openLocal()}><ExternalLink size={12} /> Abrir local</button>}
        </div>}
      </div>}
      {!summaryOnly && <RegisteredProjectServersInspector nativeAvailable={nativeAvailable} />}
      {allowWorktreeSelection && nativeAvailable && snapshot && snapshot.worktrees.length === 1 && <small className="project-environment__muted">Nenhuma outra worktree registrada.</small>}
      {!summaryOnly && nativeAvailable && scripts.length === 0 && activeDirectory && <small className="project-environment__muted" title="Nenhum script dev/start/serve/preview conhecido foi detectado no package.json. Nenhuma dependência será instalada.">Nenhum script dev/start/serve/preview conhecido.</small>}
    </div>}
    {finishPlan && <div className="finish-stage-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) closeFinishStage(); }}>
      <section className="finish-stage-dialog" role="dialog" aria-modal="true" aria-labelledby="finish-stage-title" onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); closeFinishStage(); } }}>
        <header className="finish-stage-dialog__header"><div><h2 id="finish-stage-title">Finalizar etapa</h2><p>Revise a seleção antes de criar o commit e atualizar o PR.</p></div><button type="button" className="icon-button" aria-label="Fechar confirmação" disabled={finishRunning} onClick={closeFinishStage}><X size={16} /></button></header>
        <div className="finish-stage-dialog__meta"><span><strong>Branch</strong><code>{finishPlan.branch || 'HEAD destacado'}</code></span><span><strong>Destino</strong><code>{finishPlan.pullRequest ? `PR #${finishPlan.pullRequest.number} → ${finishPlan.pullRequest.baseBranch}` : 'PR não identificado'}</code></span><span><strong>Repositório</strong><code>{finishPlan.repository}</code></span></div>
        {finishPlan.pullRequest && <a className="finish-stage-dialog__pr" href={finishPlan.pullRequest.url} target="_blank" rel="noreferrer"><GitPullRequest size={13} /> Abrir PR #{finishPlan.pullRequest.number}</a>}
        {finishPlan.blockers.length > 0 && <div className="finish-stage-dialog__blockers" role="alert"><strong>Execução bloqueada</strong>{finishPlan.blockers.map((blocker) => <p key={blocker}>{blocker}</p>)}</div>}
        <label className="finish-stage-dialog__message">Mensagem Conventional Commit <input autoFocus value={finishMessage} maxLength={120} onChange={(event) => setFinishMessage(event.target.value)} disabled={finishRunning} /><small>Proposta automática; revise ou edite antes de confirmar.</small></label>
        <div className="finish-stage-dialog__files"><h3>Arquivos ({finishSelected.length} incluídos)</h3>{finishPlan.files.length === 0 ? <p>Nenhuma alteração local encontrada.</p> : finishPlan.files.map((file) => <label className={file.includedByDefault ? '' : 'finish-stage-dialog__file--excluded'} key={file.path}>
          <input type="checkbox" checked={finishSelected.includes(file.path)} disabled={!file.includedByDefault || finishRunning} onChange={(event) => setFinishSelected((current) => event.target.checked ? [...current, file.path] : current.filter((path) => path !== file.path))} />
          <code title={file.path}>{file.path}</code><small>{file.includedByDefault ? file.status : file.reason}</small>
        </label>)}</div>
        <p className="finish-stage-dialog__notice">Arquivos ignorados, outras pastas, alterações staged não selecionadas e arquivos excluídos pela revisão não entram no commit. A detecção de segredos é heurística; revise o conteúdo dos arquivos incluídos. A API usa a autenticação GitHub configurada; o push depende da autenticação Git já disponível. Se o push falhar, o commit local permanece e as etapas seguintes param. Push/merge podem disparar workflows externos; a Normandy não inicia deploys.</p>
        <label className="finish-stage-dialog__ack"><input type="checkbox" checked={finishWorkflowAcknowledged} disabled={finishRunning} onChange={(event) => setFinishWorkflowAcknowledged(event.target.checked)} />Revisei os workflows do repositório e entendo que push/merge podem disparar automações externas.</label>
        {finishProgress.length > 0 && <ol className="finish-stage-dialog__progress" aria-label="Progresso da finalização" aria-live="polite">{finishProgress.map((item, index) => <li key={`${item.stage}-${index}`} className={`finish-stage-dialog__step--${item.state}`}><span>{item.state === 'completed' ? <Check size={13} /> : item.state === 'failed' ? <X size={13} /> : <LoaderCircle size={13} className="spin" />}</span><div><strong>{item.stage === 'review' ? 'Revisão' : item.stage === 'commit' ? 'Commit' : item.stage === 'push' ? 'Push' : item.stage === 'pr' ? 'Atualização do PR' : item.stage === 'checks' ? 'Checks e aprovação' : item.stage === 'merge' ? 'Merge' : 'Interrompido'}</strong><small>{item.detail}</small></div></li>)}</ol>}
        {finishError && <p className="finish-stage-dialog__error" role="alert">{finishError}</p>}
        <footer className="finish-stage-dialog__actions"><button type="button" className="secondary-button" disabled={finishRunning} onClick={closeFinishStage}>{finishProgress.some((item) => item.state === 'completed') || finishError ? 'Fechar' : 'Cancelar'}</button><button type="button" className="primary-button" disabled={finishPlan.blockers.length > 0 || !finishSelected.length || !finishWorkflowAcknowledged || finishError !== null || !/^(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)(\([^)]+\))?!?: .{1,100}$/.test(finishMessage.trim()) || finalizationBlocked || finishRunning} onClick={() => void confirmFinishStage()}>{finishRunning ? 'Finalizando…' : 'Confirmar commit, push e merge'}</button></footer>
      </section>
    </div>}
  </section>;
}
