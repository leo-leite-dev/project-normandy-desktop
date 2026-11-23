import { createContext } from 'react';
import type { OAuthStart } from '../services/opencode';
import type { ConnectionState, MirrorReadResult, SessionExecutionStatus } from '../types';
import type { OperationReference, WorkspaceContext } from '../services/workspace-state';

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
