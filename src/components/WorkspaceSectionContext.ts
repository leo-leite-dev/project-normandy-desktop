import { createContext } from 'react';
import type { OAuthStart } from '../services/opencode';
import type { ConnectionState, MirrorReadResult } from '../types';

export type WorkspaceSection = 'chat' | 'project' | 'sessions' | 'assets' | 'models3d' | 'mirror' | 'visualqa' | 'settings';

export interface WorkspaceSectionContextValue {
  section: WorkspaceSection;
  projectId?: string | null;
  worktreeId?: string | null;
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

export const WorkspaceSectionContext = createContext<WorkspaceSectionContextValue | null>(null);
