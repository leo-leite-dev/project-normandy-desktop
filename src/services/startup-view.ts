import type { WorkspaceSection } from '../components/WorkspaceSectionContext';

const STORAGE_KEY = 'normandy:last-view:v1';
const workspaceSections = new Set<WorkspaceSection>([
  'chat', 'project', 'sessions', 'assets', 'models3d', 'mirror', 'visualqa', 'settings',
]);

export interface StartupView {
  profile: 'personal' | 'project';
  section: WorkspaceSection;
}

export function readStartupView(storage: Pick<Storage, 'getItem'> | null = globalThis.localStorage): StartupView | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object') return null;
    const record = value as Record<string, unknown>;
    if ((record.profile !== 'personal' && record.profile !== 'project')
      || typeof record.section !== 'string' || !workspaceSections.has(record.section as WorkspaceSection)) return null;
    return { profile: record.profile, section: record.section as WorkspaceSection };
  } catch {
    return null;
  }
}

export function writeStartupView(view: StartupView, storage: Pick<Storage, 'setItem'> | null = globalThis.localStorage): void {
  if (!storage) return;
  try { storage.setItem(STORAGE_KEY, JSON.stringify(view)); } catch { /* a preferência de abertura é opcional */ }
}
