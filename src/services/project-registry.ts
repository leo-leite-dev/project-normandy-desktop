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
  openProjectIds: string[];
  selectedProjectId: string | null;
  availability: ProjectAvailability[];
}

export interface ProjectExecutionContext {
  projectId: string;
  worktreeId: string | null;
  sessionId: string | null;
  operationId: string | null;
}

export interface ProjectWindowContext {
  visibleProjectId: string | null;
  openProjectIds: readonly string[];
}

function validateSnapshot(value: unknown): ProjectRegistrySnapshot {
  if (!value || typeof value !== 'object') throw new Error('O catálogo retornado pela Normandy está inválido.');
  const snapshot = value as Partial<ProjectRegistrySnapshot>;
  if (snapshot.schemaVersion !== 1 || !Array.isArray(snapshot.projects) || !Array.isArray(snapshot.openProjectIds)
    || !Array.isArray(snapshot.availability) || !(snapshot.selectedProjectId === null || typeof snapshot.selectedProjectId === 'string')) {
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
  if (new Set(snapshot.openProjectIds).size !== snapshot.openProjectIds.length
    || snapshot.openProjectIds.some((id) => typeof id !== 'string' || !ids.has(id))
    || (snapshot.selectedProjectId !== null && !snapshot.openProjectIds.includes(snapshot.selectedProjectId))) {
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

export function legacyProjectDirectoryCandidates(snapshot: ProjectRegistrySnapshot, projectId: ProjectId): string[] {
  const project = snapshot.projects.find((item) => item.id === projectId);
  if (!project) return [];
  const seen = new Set<string>();
  return [project.directory, ...project.alternateDirectories, ...project.worktrees.map((worktree) => worktree.directory)]
    .filter((directory) => {
      const key = directory.replaceAll('/', '\\').replace(/\\+$/, '').toLowerCase();
      if (!directory || seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export const projectRegistry = {
  get: async () => validateSnapshot(await invoke<unknown>('project_registry_get')),
  register: async (directory: string) => validateSnapshot(await invoke<unknown>('project_registry_register', { directory })),
  open: async (projectId: string) => validateSnapshot(await invoke<unknown>('project_registry_open', { projectId })),
  select: async (projectId: string) => validateSnapshot(await invoke<unknown>('project_registry_select', { projectId })),
  close: async (projectId: string) => validateSnapshot(await invoke<unknown>('project_registry_close', { projectId })),
  setSession: async (projectId: string, worktreeId: string, sessionId: string | null) => validateSnapshot(await invoke<unknown>('project_registry_set_session', { projectId, worktreeId, sessionId })),
  reassociate: async (projectId: string, directory: string) => validateSnapshot(await invoke<unknown>('project_registry_reassociate', { projectId, directory })),
};
