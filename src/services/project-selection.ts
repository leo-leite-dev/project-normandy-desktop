export interface ProjectSelectionState {
  projectRoot: string;
  selectedWorktreeDirectory: string | null;
  personalMode: boolean;
  sessionId: string | null;
}

export function applyProjectFolderSelection(
  current: ProjectSelectionState,
  selection: unknown,
): ProjectSelectionState {
  if (typeof selection !== 'string' || !selection.trim()) return current;
  return {
    projectRoot: selection,
    selectedWorktreeDirectory: null,
    personalMode: false,
    sessionId: null,
  };
}
