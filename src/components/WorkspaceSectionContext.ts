import { createContext } from 'react';
import type { OAuthStart } from '../services/opencode';
import type { ConnectionState, MirrorReadResult, SessionExecutionStatus } from '../types';
import type { OperationReference, WorkspaceContext } from '../services/workspace-state';
import type { ProjectRegistrySnapshot, ProjectWindowContext } from '../services/project-registry';

export type WorkspaceSection = 'chat' | 'project' | 'sessions' | 'assets' | 'models3d' | 'mirror' | 'visualqa' | 'settings';

export interface WorkspaceSectionContextValue {
  section: WorkspaceSection;
  workspaceContext?: WorkspaceContext;
  mirror: MirrorReadResult | null;
  portraitUrl: string | null;
  mirrorLoading: boolean;
  mirrorError: string | null;
  personalConnection: ConnectionState;
  navigate: (section: WorkspaceSection) => void;
  refreshMirror: () => void;
  openMirrorControls: () => void;
  projectProviderOAuth?: {
    start: (providerId: string, methodId: string) => Promise<OAuthStart>;
    complete: (flow: OAuthStart, code?: string) => Promise<void>;
    cancel: (flow: OAuthStart) => Promise<void>;
  } | null;
  projectTabs?: {
    snapshot: ProjectRegistrySnapshot | null;
    windowContext: ProjectWindowContext;
    operationStatuses: Readonly<Record<string, OperationReference['status']>>;
    busy: boolean;
    error: string | null;
    preview: boolean;
    onAdd: () => void;
    onCreateWorktree: (projectId: string, baseWorktreeId: string) => void;
    onOpen: (projectId: string, worktreeId: string) => void;
    onSelect: (projectId: string, worktreeId: string) => void;
    onClose: (projectId: string, worktreeId: string) => void;
    onReassociate: (projectId: string) => void;
  };
}

export interface TaskOperationNavigationContextValue {
  operations: OperationReference[];
  selectedOperationId: string | null;
  onSelectOperation: (operationId: string) => void;
}

export interface ExecutionPresentationContextValue {
  status: SessionExecutionStatus | null;
  error: string | null;
}

export const WorkspaceSectionContext = createContext<WorkspaceSectionContextValue | null>(null);
export const ExecutionPresentationContext = createContext<ExecutionPresentationContextValue>({ status: null, error: null });
export const TaskOperationNavigationContext = createContext<TaskOperationNavigationContextValue>({
  operations: [],
  selectedOperationId: null,
  onSelectOperation: () => undefined,
});
