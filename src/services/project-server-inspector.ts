import { projectEnvironment } from './project-environment';
import { projectRegistry } from './project-registry';
import type { ProjectLocalhostCandidate } from '../types';

export interface InspectedProjectServers {
  projectId: string;
  projectName: string;
  worktreeDirectory: string | null;
  selected: boolean;
  frontends: ProjectLocalhostCandidate[];
  error: string | null;
}

export interface RegisteredProjectServersInspection {
  projects: InspectedProjectServers[];
  unassociated: ProjectLocalhostCandidate[];
}

export async function inspectRegisteredProjectServers(
  excludeUrl: string | null,
): Promise<RegisteredProjectServersInspection> {
  const registry = await projectRegistry.get();
  const scans = await Promise.all(registry.projects.map(async (project) => {
    const selectedWorktree = project.worktrees.find((worktree) => worktree.id === project.selectedWorktreeId);
    if (!selectedWorktree) {
      return {
        projectId: project.id,
        projectName: project.name,
        worktreeDirectory: null,
        selected: project.id === registry.selectedProjectId,
        frontends: [],
        candidates: [],
        error: 'A worktree selecionada não está disponível no registro local.',
      } satisfies InspectedProjectServers & { candidates: ProjectLocalhostCandidate[] };
    }
    try {
      const candidates = await projectEnvironment.localhostCandidates(selectedWorktree.directory, excludeUrl);
      return {
        projectId: project.id,
        projectName: project.name,
        worktreeDirectory: selectedWorktree.directory,
        selected: project.id === registry.selectedProjectId,
        frontends: candidates.filter((candidate) => candidate.verifiedForWorktree),
        candidates,
        error: null,
      };
    } catch (reason) {
      return {
        projectId: project.id,
        projectName: project.name,
        worktreeDirectory: selectedWorktree.directory,
        selected: project.id === registry.selectedProjectId,
        frontends: [],
        candidates: [],
        error: reason instanceof Error ? reason.message : 'Não foi possível inspecionar esta worktree.',
      };
    }
  }));

  const associatedPorts = new Set(scans.flatMap((scan) => scan.frontends.map((candidate) => candidate.port)));
  const unassociated = new Map<number, ProjectLocalhostCandidate>();
  for (const scan of scans) {
    for (const candidate of scan.candidates) {
      if (!associatedPorts.has(candidate.port)) unassociated.set(candidate.port, candidate);
    }
  }

  return {
    projects: scans.map(({ candidates: _candidates, ...project }) => project),
    unassociated: [...unassociated.values()].sort((left, right) => left.port - right.port),
  };
}
