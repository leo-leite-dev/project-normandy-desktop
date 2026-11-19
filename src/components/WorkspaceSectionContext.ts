import { createContext } from 'react';
import type { ConnectionState, MirrorReadResult } from '../types';

export type WorkspaceSection = 'chat' | 'project' | 'sessions' | 'assets' | 'models3d' | 'mirror' | 'visualqa' | 'settings';

export interface WorkspaceSectionContextValue {
  section: WorkspaceSection;
  mirror: MirrorReadResult | null;
  portraitUrl: string | null;
  mirrorLoading: boolean;
  mirrorError: string | null;
  personalConnection: ConnectionState;
  navigate: (section: WorkspaceSection) => void;
  refreshMirror: () => void;
  openMirrorControls: () => void;
}

export const WorkspaceSectionContext = createContext<WorkspaceSectionContextValue | null>(null);
