import { describe, expect, it } from 'vitest';
import {
  legacyProjectDirectoryCandidates,
  projectWorkspaceContextForDirectory,
  workspaceProjectGroups,
  workspaceWorktreeDisplayName,
  type ProjectRegistrySnapshot,
} from './project-registry';

describe('compatibilidade dos caminhos legados de projeto', () => {
  it('retém caminho atual, aliases e worktrees sem duplicar a mesma pasta', () => {
    const snapshot: ProjectRegistrySnapshot = {
      schemaVersion: 1,
      projects: [{
        id: 'project-id', name: 'Projeto', directory: 'C:\\Projetos\\Atual',
        alternateDirectories: ['C:\\Projetos\\Antigo', 'c:/projetos/atual'],
        worktrees: [
          { id: 'tree-current', directory: 'C:\\Projetos\\Atual', gitCommonDirectory: null, selectedSessionId: 'ses_current' },
          { id: 'tree-feature', directory: 'C:\\Projetos\\feature', gitCommonDirectory: 'C:\\Projetos\\.git', selectedSessionId: null },
        ],
        selectedWorktreeId: 'tree-current', metadata: {}, createdAt: 1, updatedAt: 1,
      }],
      openProjectIds: ['project-id'],
      openProjectTabs: [{ projectId: 'project-id', worktreeId: 'tree-current' }],
      selectedProjectId: 'project-id', selectedWorktreeId: 'tree-current',
      availability: [{ projectId: 'project-id', available: true, moved: false, directory: 'C:\\Projetos\\Atual' }],
    };

    expect(legacyProjectDirectoryCandidates(snapshot, 'project-id')).toEqual([
      'C:\\Projetos\\Atual', 'C:\\Projetos\\Antigo', 'C:\\Projetos\\feature',
    ]);
    expect(legacyProjectDirectoryCandidates(snapshot, 'missing')).toEqual([]);
  });

  it('associa o contexto somente à worktree cujo diretório corresponde exatamente', () => {
    const snapshot: ProjectRegistrySnapshot = {
      schemaVersion: 1,
      projects: [{
        id: 'project-id', name: 'Projeto', directory: 'C:\\Projetos\\main', alternateDirectories: [],
        worktrees: [
          { id: 'tree-main', directory: 'C:\\Projetos\\main', gitCommonDirectory: 'C:\\Projetos\\.git', selectedSessionId: 'ses_main' },
          { id: 'tree-feature', directory: 'C:\\Projetos\\feature\\task-continuation', gitCommonDirectory: 'C:\\Projetos\\.git', selectedSessionId: null },
        ],
        selectedWorktreeId: 'tree-main', metadata: {}, createdAt: 1, updatedAt: 1,
      }],
      openProjectIds: ['project-id'],
      openProjectTabs: [{ projectId: 'project-id', worktreeId: 'tree-main' }],
      selectedProjectId: 'project-id', selectedWorktreeId: 'tree-main',
      availability: [{ projectId: 'project-id', available: true, moved: false, directory: 'C:\\Projetos\\main' }],
    };

    expect(projectWorkspaceContextForDirectory(snapshot, 'c:/projetos/feature/task-continuation/')).toEqual({
      instance: 'project', projectId: 'project-id', worktreeId: 'tree-feature', directory: 'c:/projetos/feature/task-continuation/',
    });
    expect(projectWorkspaceContextForDirectory(snapshot, 'C:\\Projetos\\unknown')).toEqual({
      instance: 'project', projectId: null, worktreeId: null, directory: 'C:\\Projetos\\unknown',
    });
  });

  it('agrupa registros pela identidade do repositório e mantém clones independentes separados', () => {
    const snapshot: ProjectRegistrySnapshot = {
      schemaVersion: 1,
      projects: [
        {
          id: 'repo-main', name: 'Normandy-Mobile-Bridge', directory: 'C:\\worktrees\\Normandy-Mobile-Bridge', alternateDirectories: [],
          worktrees: [
            { id: 'tree-main', directory: 'D:\\repos\\normandy', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: 'ses_main' },
            { id: 'tree-mobile-bridge', directory: 'C:\\worktrees\\Normandy-Mobile-Bridge', gitCommonDirectory: null, selectedSessionId: 'ses_mobile' },
          ],
          selectedWorktreeId: 'tree-mobile-bridge', metadata: {}, createdAt: 1, updatedAt: 1,
        },
        {
          id: 'repo-visual-qa', name: 'Normandy-Visual-QA', directory: 'C:\\worktrees\\Normandy-Visual-QA', alternateDirectories: [],
          worktrees: [{ id: 'tree-visual-qa', directory: 'C:\\worktrees\\Normandy-Visual-QA', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: 'ses_qa' }],
          selectedWorktreeId: 'tree-visual-qa', metadata: {}, createdAt: 2, updatedAt: 2,
        },
        {
          id: 'repo-clone', name: 'Normandy Clone', directory: 'D:\\clones\\normandy', alternateDirectories: [],
          worktrees: [{ id: 'tree-clone', directory: 'D:\\clones\\normandy', gitCommonDirectory: 'D:\\clones\\normandy\\.git', selectedSessionId: null }],
          selectedWorktreeId: 'tree-clone', metadata: {}, createdAt: 3, updatedAt: 3,
        },
        {
          id: 'folder-project', name: 'Pasta sem Git', directory: 'D:\\projects\\plain', alternateDirectories: [],
          worktrees: [{ id: 'tree-plain', directory: 'D:\\projects\\plain', gitCommonDirectory: null, selectedSessionId: null }],
          selectedWorktreeId: 'tree-plain', metadata: {}, createdAt: 4, updatedAt: 4,
        },
      ],
      repositoryGroups: [
        {
          principalProjectId: 'repo-main', principalWorktreeId: 'tree-main',
          principalDirectory: 'D:\\repos\\normandy', principalName: 'Normandy Desktop', isGitRepository: true,
          selectable: true,
          projectIds: ['repo-visual-qa', 'repo-main'],
          worktrees: [
            { projectId: 'repo-main', worktreeId: 'tree-main', status: 'active' },
            { projectId: 'repo-main', worktreeId: 'tree-mobile-bridge', status: 'historical' },
            { projectId: 'repo-visual-qa', worktreeId: 'tree-visual-qa', status: 'active' },
          ],
        },
        {
          principalProjectId: 'repo-clone', principalWorktreeId: 'tree-clone',
          principalDirectory: 'D:\\clones\\normandy', principalName: 'Normandy Clone', isGitRepository: true,
          selectable: true, projectIds: ['repo-clone'],
          worktrees: [{ projectId: 'repo-clone', worktreeId: 'tree-clone', status: 'active' }],
        },
        {
          principalProjectId: 'folder-project', principalWorktreeId: 'tree-plain',
          principalDirectory: 'D:\\projects\\plain', principalName: 'Pasta sem Git', isGitRepository: false,
          selectable: true, projectIds: ['folder-project'],
          worktrees: [{ projectId: 'folder-project', worktreeId: 'tree-plain', status: 'active' }],
        },
      ],
      openProjectIds: [], openProjectTabs: [], selectedProjectId: null, selectedWorktreeId: null, availability: [],
    };

    const groups = workspaceProjectGroups(snapshot);
    expect(groups.map((group) => group.principal.id)).toEqual(['repo-main', 'repo-clone', 'folder-project']);
    expect(groups[0]?.name).toBe('Normandy Desktop');
    expect(groups[0]?.principal.name).toBe('Normandy-Mobile-Bridge');
    expect(groups[0]?.worktrees.map(({ project, worktree }) => [project.id, worktree.id])).toEqual([
      ['repo-main', 'tree-main'], ['repo-main', 'tree-mobile-bridge'], ['repo-visual-qa', 'tree-visual-qa'],
    ]);
    expect(groups[0]?.secondaryWorktrees.map(({ worktree }) => worktree.id)).toEqual(['tree-mobile-bridge', 'tree-visual-qa']);
    expect(groups[0]?.secondaryWorktrees.find(({ worktree }) => worktree.id === 'tree-mobile-bridge')?.status).toBe('historical');
    expect(groups[0]?.worktrees.find(({ worktree }) => worktree.id === 'tree-visual-qa')?.worktree.selectedSessionId).toBe('ses_qa');
  });

  it('exibe main na worktree principal Git e conserva o nome da pasta nas secundárias', () => {
    const snapshot: ProjectRegistrySnapshot = {
      schemaVersion: 1,
      projects: [
        {
          id: 'repo-main', name: 'Normandy', directory: 'D:\\repos\\normandy', alternateDirectories: [],
          worktrees: [{ id: 'tree-main', directory: 'D:\\repos\\normandy', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: null }],
          selectedWorktreeId: 'tree-main', metadata: {}, createdAt: 1, updatedAt: 1,
        },
        {
          id: 'repo-feature', name: 'Normandy QA', directory: 'D:\\worktrees\\normandy-qa', alternateDirectories: [],
          worktrees: [{ id: 'tree-feature', directory: 'D:\\worktrees\\normandy-qa', gitCommonDirectory: 'D:\\repos\\normandy\\.git', selectedSessionId: null }],
          selectedWorktreeId: 'tree-feature', metadata: {}, createdAt: 2, updatedAt: 2,
        },
      ],
      repositoryGroups: [{
        principalProjectId: 'repo-main', principalWorktreeId: 'tree-main',
        principalDirectory: 'D:\\repos\\normandy', principalName: 'Normandy', isGitRepository: true,
        selectable: true, projectIds: ['repo-main', 'repo-feature'],
        worktrees: [
          { projectId: 'repo-main', worktreeId: 'tree-main', status: 'active' },
          { projectId: 'repo-feature', worktreeId: 'tree-feature', status: 'active' },
        ],
      }],
      openProjectIds: [], openProjectTabs: [], selectedProjectId: 'repo-main', selectedWorktreeId: 'tree-main',
      availability: [
        { projectId: 'repo-main', available: true, moved: false, directory: 'D:\\repos\\normandy' },
        { projectId: 'repo-feature', available: true, moved: false, directory: 'D:\\worktrees\\normandy-qa' },
      ],
    };

    expect(workspaceWorktreeDisplayName(snapshot, 'repo-main', 'tree-main', 'D:\\repos\\normandy')).toBe('main');
    expect(workspaceWorktreeDisplayName(snapshot, 'repo-feature', 'tree-feature', 'D:\\worktrees\\normandy-qa')).toBe('normandy-qa');
  });
});
