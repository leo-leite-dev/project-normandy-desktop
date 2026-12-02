import { invoke } from '@tauri-apps/api/core';

export type ProjectId = string;
export type WorktreeId = string;
export type SessionId = string;
export type OperationId = string;

export interface ProjectWorktreeRef {
  id: string;
  directory: string;
  gitCommonDirectory: string | null;
  selectedSessionId: string | null;
}

export interface ProjectRecord {
  id: string;
  name: string;
  directory: string;
  alternateDirectories: string[];
  worktrees: ProjectWorktreeRef[];
  selectedWorktreeId: string;
  metadata: Record<string, string>;
  createdAt: number;
  updatedAt: number;
}

export interface ProjectAvailability {
  projectId: string;
  available: boolean;
  moved: boolean;
  directory: string;
}

export interface ProjectRegistrySnapshot {
  schemaVersion: number;
  projects: ProjectRecord[];
  repositoryGroups?: ProjectRepositoryGroup[];
  openProjectIds: string[];
  openProjectTabs: ProjectTabRef[];
  selectedProjectId: string | null;
  selectedWorktreeId: string | null;
  availability: ProjectAvailability[];
}

export interface ProjectRepositoryGroup {
  principalProjectId: string;
  principalWorktreeId: string;
  principalDirectory: string;
  principalName: string;
  gitCommonDirectory?: string | null;
  isGitRepository: boolean;
  selectable: boolean;
  projectIds: string[];
  worktrees: Array<{ projectId: string; worktreeId: string; status: 'active' | 'historical' | 'prunable' }>;
}

export interface WorkspaceProjectGroup {
  principal: ProjectRecord;
  name: string;
  isGitRepository: boolean;
  selectable: boolean;
  projects: ProjectRecord[];
  principalWorktree: { project: ProjectRecord; worktree: ProjectWorktreeRef; status: 'active' | 'historical' | 'prunable' };
  worktrees: Array<{ project: ProjectRecord; worktree: ProjectWorktreeRef; status: 'active' | 'historical' | 'prunable' }>;
  secondaryWorktrees: Array<{ project: ProjectRecord; worktree: ProjectWorktreeRef; status: 'active' | 'historical' | 'prunable' }>;
}

export interface ProjectTabRef {
  projectId: string;
  worktreeId: string;
}

export interface ProjectExecutionContext {
  projectId: string;
  worktreeId: string | null;
  sessionId: string | null;
  operationId: string | null;
}

function normalizedProjectDirectory(directory: string): string {
  return directory.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
}

export function projectWorkspaceContextForDirectory(
  snapshot: ProjectRegistrySnapshot | null,
  directory: string,
): { instance: 'project'; projectId: string | null; worktreeId: string | null; directory: string } {
  const normalizedDirectory = normalizedProjectDirectory(directory);
  const project = normalizedDirectory
    ? snapshot?.projects.find((candidate) => candidate.worktrees.some((worktree) => normalizedProjectDirectory(worktree.directory) === normalizedDirectory))
    : undefined;
  const worktree = project?.worktrees.find((candidate) => normalizedProjectDirectory(candidate.directory) === normalizedDirectory);
  return { instance: 'project', projectId: project?.id ?? null, worktreeId: worktree?.id ?? null, directory };
}

export interface ProjectWindowContext {
  visibleProjectId: string | null;
  visibleWorktreeId: string | null;
  openProjectTabs: readonly ProjectTabRef[];
}

function validateSnapshot(value: unknown): ProjectRegistrySnapshot {
  if (!value || typeof value !== 'object') throw new Error('O catálogo retornado pela Normandy está inválido.');
  const snapshot = value as Partial<ProjectRegistrySnapshot>;
  if (snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.projects) || !Array.isArray(snapshot.openProjectIds)
    || !Array.isArray(snapshot.openProjectTabs) || !Array.isArray(snapshot.availability)
    || !(snapshot.selectedProjectId === null || typeof snapshot.selectedProjectId === 'string')
    || !(snapshot.selectedWorktreeId === null || typeof snapshot.selectedWorktreeId === 'string')) {
    throw new Error('O catálogo retornado pela Normandy não corresponde à versão suportada.');
  }
  const ids = new Set<string>();
  for (const project of snapshot.projects) {
    if (!project || typeof project.id !== 'string' || !project.id || ids.has(project.id)
      || typeof project.name !== 'string' || typeof project.directory !== 'string'
      || !Array.isArray(project.alternateDirectories) || !Array.isArray(project.worktrees)
      || typeof project.selectedWorktreeId !== 'string' || !project.metadata || typeof project.metadata !== 'object'
      || Object.values(project.metadata).some((item) => typeof item !== 'string')
      || !Number.isSafeInteger(project.createdAt) || !Number.isSafeInteger(project.updatedAt)) {
      throw new Error('O catálogo contém um registro de projeto inválido.');
    }
    const worktreeIds = new Set<string>();
    for (const worktree of project.worktrees) {
      if (!worktree || typeof worktree.id !== 'string' || worktreeIds.has(worktree.id)
        || typeof worktree.directory !== 'string'
        || !(worktree.gitCommonDirectory === null || typeof worktree.gitCommonDirectory === 'string')
        || !(worktree.selectedSessionId === null || typeof worktree.selectedSessionId === 'string')) {
        throw new Error('O catálogo contém uma worktree inválida.');
      }
      worktreeIds.add(worktree.id);
    }
    if (!worktreeIds.has(project.selectedWorktreeId)
      || project.alternateDirectories.some((directory) => typeof directory !== 'string')) {
      throw new Error('O catálogo contém caminhos alternativos ou worktree selecionada inválidos.');
    }
    ids.add(project.id);
  }
  if (snapshot.repositoryGroups !== undefined) {
    if (!Array.isArray(snapshot.repositoryGroups)) throw new Error('O catálogo contém grupos de repositórios inválidos.');
    const groupedProjectIds = new Set<string>();
    for (const group of snapshot.repositoryGroups) {
      if (!group || typeof group.principalProjectId !== 'string' || !Array.isArray(group.projectIds)
        || typeof group.principalWorktreeId !== 'string' || typeof group.principalDirectory !== 'string'
        || typeof group.principalName !== 'string' || !group.principalName.trim()
        || (group.gitCommonDirectory !== undefined
          && !(group.gitCommonDirectory === null || typeof group.gitCommonDirectory === 'string'))
        || typeof group.isGitRepository !== 'boolean' || typeof group.selectable !== 'boolean'
        || !Array.isArray(group.worktrees)
        || group.projectIds.length === 0 || !group.projectIds.includes(group.principalProjectId)
        || !snapshot.projects.some((project) => project.id === group.principalProjectId)
        || group.projectIds.some((id) => typeof id !== 'string' || !ids.has(id) || groupedProjectIds.has(id))) {
        throw new Error('O catálogo contém um grupo de repositórios inválido ou ambíguo.');
      }
      const worktreeKeys = new Set<string>();
      const worktreeDirectories = new Set<string>();
      let principalWorktreeMatches = 0;
      let principalWorktreeIsActive = false;
      for (const reference of group.worktrees) {
        const owner = snapshot.projects.find((project) => project.id === reference.projectId);
        const worktree = owner?.worktrees.find((item) => item.id === reference.worktreeId);
        const key = JSON.stringify([reference.projectId, reference.worktreeId]);
        const directoryKey = worktree ? normalizedProjectDirectory(worktree.directory) : '';
        if (!owner || !group.projectIds.includes(owner.id) || !worktree || !directoryKey
          || !['active', 'historical', 'prunable'].includes(reference.status)
          || worktreeKeys.has(key) || worktreeDirectories.has(directoryKey)) {
          throw new Error('O grupo contém uma worktree não verificada ou duplicada.');
        }
        worktreeKeys.add(key);
        worktreeDirectories.add(directoryKey);
        if (reference.projectId === group.principalProjectId && reference.worktreeId === group.principalWorktreeId
          && directoryKey === normalizedProjectDirectory(group.principalDirectory)) {
          principalWorktreeMatches += 1;
          principalWorktreeIsActive = reference.status === 'active';
        }
      }
      if (principalWorktreeMatches !== 1 || (group.selectable && !principalWorktreeIsActive)) {
        throw new Error('O grupo não aponta para uma worktree principal ativa e registrada.');
      }
      for (const id of group.projectIds) groupedProjectIds.add(id);
    }
    if (groupedProjectIds.size !== ids.size) throw new Error('O catálogo não agrupou todos os projetos.');
  }
  const openTabs = new Set<string>();
  const openTabProjectIds = new Set<string>();
  for (const tab of snapshot.openProjectTabs) {
    if (!tab || typeof tab !== 'object') throw new Error('O catálogo contém uma aba de projeto/worktree inválida.');
    const project = snapshot.projects.find((item) => item.id === tab.projectId);
    if (typeof tab.projectId !== 'string' || typeof tab.worktreeId !== 'string'
      || !project?.worktrees.some((worktree) => worktree.id === tab.worktreeId)
      || openTabs.has(JSON.stringify([tab.projectId, tab.worktreeId]))) {
      throw new Error('O catálogo contém uma aba de projeto/worktree inválida ou duplicada.');
    }
    openTabs.add(JSON.stringify([tab.projectId, tab.worktreeId]));
    openTabProjectIds.add(tab.projectId);
  }
  if (new Set(snapshot.openProjectIds).size !== snapshot.openProjectIds.length
    || snapshot.openProjectIds.some((id) => typeof id !== 'string' || !ids.has(id))
    || snapshot.openProjectIds.length !== openTabProjectIds.size
    || snapshot.openProjectIds.some((id) => !openTabProjectIds.has(id))
    || (snapshot.selectedProjectId !== null && (!snapshot.openProjectIds.includes(snapshot.selectedProjectId)
      || snapshot.projects.find((project) => project.id === snapshot.selectedProjectId)?.selectedWorktreeId !== snapshot.selectedWorktreeId
      || !snapshot.openProjectTabs.some((tab) => tab.projectId === snapshot.selectedProjectId && tab.worktreeId === snapshot.selectedWorktreeId)))
    || (snapshot.selectedProjectId === null && snapshot.selectedWorktreeId !== null)) {
    throw new Error('As abas retornadas pelo catálogo não correspondem aos projetos cadastrados.');
  }
  const availabilityIds = new Set<string>();
  for (const availability of snapshot.availability) {
    if (!availability || typeof availability.projectId !== 'string' || !ids.has(availability.projectId)
      || availabilityIds.has(availability.projectId) || typeof availability.available !== 'boolean'
      || typeof availability.moved !== 'boolean' || typeof availability.directory !== 'string') {
      throw new Error('O catálogo contém estado de disponibilidade inválido.');
    }
    availabilityIds.add(availability.projectId);
  }
  if (availabilityIds.size !== ids.size) throw new Error('O catálogo não informou disponibilidade para todos os projetos.');
  return snapshot as ProjectRegistrySnapshot;
}

export function workspaceProjectGroups(snapshot: ProjectRegistrySnapshot | null): WorkspaceProjectGroup[] {
  if (!snapshot) return [];
  const definitions = snapshot.repositoryGroups?.length
    ? snapshot.repositoryGroups
    : snapshot.projects.map((project) => {
      const principalWorktree = project.worktrees.find((worktree) => worktree.id === project.selectedWorktreeId)
        ?? project.worktrees[0];
      return {
        principalProjectId: project.id,
        principalWorktreeId: principalWorktree?.id ?? '',
        principalDirectory: principalWorktree?.directory ?? project.directory,
        principalName: project.name,
        isGitRepository: false,
        selectable: true,
        projectIds: [project.id],
        worktrees: principalWorktree ? [{ projectId: project.id, worktreeId: principalWorktree.id, status: 'active' as const }] : [],
      };
    });
  return definitions.flatMap((definition) => {
    const registeredProjects = definition.projectIds
      .map((id) => snapshot.projects.find((project) => project.id === id))
      .filter((project): project is ProjectRecord => Boolean(project));
    const principal = registeredProjects.find((project) => project.id === definition.principalProjectId);
    if (!principal) return [];
    const projects = [principal, ...registeredProjects.filter((project) => project.id !== principal.id)];
    const worktrees = definition.worktrees.flatMap((reference) => {
      const project = projects.find((item) => item.id === reference.projectId);
      const worktree = project?.worktrees.find((item) => item.id === reference.worktreeId);
      return project && worktree ? [{ project, worktree, status: reference.status }] : [];
    });
    const principalWorktree = worktrees.find(({ project, worktree }) => project.id === principal.id
      && worktree.id === definition.principalWorktreeId
      && normalizedProjectDirectory(worktree.directory) === normalizedProjectDirectory(definition.principalDirectory));
    if (!principalWorktree) return [];
    const secondaryWorktrees = worktrees.filter(({ project, worktree }) =>
      project.id !== principalWorktree.project.id || worktree.id !== principalWorktree.worktree.id);
    return [{ principal, name: definition.principalName, isGitRepository: definition.isGitRepository,
      selectable: definition.selectable, projects, principalWorktree, worktrees, secondaryWorktrees }];
  });
}

export function workspaceWorktreeDisplayName(
  snapshot: ProjectRegistrySnapshot | null,
  projectId: string | null,
  worktreeId: string | null,
  directory: string,
): string {
  const group = workspaceProjectGroups(snapshot).find(({ worktrees }) =>
    worktrees.some(({ project, worktree }) => project.id === projectId && worktree.id === worktreeId));
  if (group?.isGitRepository
    && group.principalWorktree.project.id === projectId
    && group.principalWorktree.worktree.id === worktreeId) return 'main';
  return directory.split(/[\\/]/).filter(Boolean).at(-1) ?? '';
}

export function workspaceWorktreeOptionValue(projectId: string, worktreeId: string): string {
  return JSON.stringify([projectId, worktreeId]);
}

export function legacyProjectDirectoryCandidates(snapshot: ProjectRegistrySnapshot, projectId: ProjectId): string[] {
  const project = snapshot.projects.find((item) => item.id === projectId);
  if (!project) return [];
  const seen = new Set<string>();
  return [project.directory, ...project.alternateDirectories, ...project.worktrees.map((worktree) => worktree.directory)]
    .filter((directory) => {
      const key = normalizedProjectDirectory(directory);
      if (!directory || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

async function syncProjectWorktrees(projectId: ProjectId): Promise<ProjectRegistrySnapshot> {
  return validateSnapshot(await invoke<unknown>('project_registry_sync_worktrees', { projectId }));
}

export const projectRegistry = {
  get: async () => validateSnapshot(await invoke<unknown>('project_registry_get')),
  register: async (directory: string) => {
    const snapshot = validateSnapshot(await invoke<unknown>('project_registry_register', { directory }));
    return snapshot.selectedProjectId ? syncProjectWorktrees(snapshot.selectedProjectId) : snapshot;
  },
  syncWorktrees: syncProjectWorktrees,
  createWorktree: async (projectId: string, baseWorktreeId: string) => validateSnapshot(await invoke<unknown>('project_registry_create_worktree', { projectId, baseWorktreeId })),
  open: async (projectId: string, worktreeId?: string) => {
    const snapshot = validateSnapshot(await invoke<unknown>('project_registry_open', { projectId, worktreeId }));
    return syncProjectWorktrees(projectId).catch(() => snapshot);
  },
  select: async (projectId: string, worktreeId?: string) => {
    const snapshot = validateSnapshot(await invoke<unknown>('project_registry_select', { projectId, worktreeId }));
    return syncProjectWorktrees(projectId).catch(() => snapshot);
  },
  close: async (projectId: string, worktreeId?: string) => validateSnapshot(await invoke<unknown>('project_registry_close', { projectId, worktreeId })),
  setSession: async (projectId: string, worktreeId: string, sessionId: string | null) => validateSnapshot(await invoke<unknown>('project_registry_set_session', { projectId, worktreeId, sessionId })),
  reassociate: async (projectId: string, directory: string) => {
    const snapshot = validateSnapshot(await invoke<unknown>('project_registry_reassociate', { projectId, directory }));
    return syncProjectWorktrees(projectId).catch(() => snapshot);
  },
};
