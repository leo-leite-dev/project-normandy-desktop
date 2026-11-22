// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ProjectTabs } from './ProjectTabs';
import type { ProjectRegistrySnapshot } from '../services/project-registry';

const snapshot: ProjectRegistrySnapshot = {
  schemaVersion: 1,
  projects: [
    { id: 'project-a', name: 'Projeto A', directory: 'C:\\Projetos\\A', alternateDirectories: [], worktrees: [{ id: 'worktree-a', directory: 'C:\\Projetos\\A', gitCommonDirectory: null, selectedSessionId: null }], selectedWorktreeId: 'worktree-a', metadata: {}, createdAt: 1, updatedAt: 1 },
    { id: 'project-b', name: 'Projeto B', directory: 'C:\\Projetos\\B', alternateDirectories: [], worktrees: [{ id: 'worktree-b', directory: 'C:\\Projetos\\B', gitCommonDirectory: null, selectedSessionId: null }], selectedWorktreeId: 'worktree-b', metadata: {}, createdAt: 2, updatedAt: 2 },
    { id: 'project-c', name: 'Projeto C', directory: 'C:\\Projetos\\C', alternateDirectories: [], worktrees: [{ id: 'worktree-c', directory: 'C:\\Projetos\\C', gitCommonDirectory: null, selectedSessionId: null }], selectedWorktreeId: 'worktree-c', metadata: {}, createdAt: 3, updatedAt: 3 },
  ],
  openProjectIds: ['project-a', 'project-b'],
  openProjectTabs: [
    { projectId: 'project-a', worktreeId: 'worktree-a' },
    { projectId: 'project-b', worktreeId: 'worktree-b' },
  ],
  selectedProjectId: 'project-a',
  selectedWorktreeId: 'worktree-a',
  availability: [
    { projectId: 'project-a', available: true, moved: false, directory: 'C:\\Projetos\\A' },
    { projectId: 'project-b', available: true, moved: false, directory: 'C:\\Projetos\\B' },
    { projectId: 'project-c', available: false, moved: false, directory: 'C:\\Projetos\\C' },
  ],
};

describe('ProjectTabs', () => {
  afterEach(() => cleanup());

  it('shows a real coordinator status in the originating project tab', () => {
    render(<ProjectTabs
      snapshot={snapshot}
      windowContext={{ visibleProjectId: 'project-b', visibleWorktreeId: 'worktree-b', openProjectTabs: snapshot.openProjectTabs }}
      operationStatuses={{ 'project-a': 'running', 'project-b': 'completed' }}
      busy={false} error={null} onAdd={vi.fn()} onCreateWorktree={vi.fn()} onOpen={vi.fn()} onSelect={vi.fn()} onClose={vi.fn()} onReassociate={vi.fn()}
    />);
    expect(screen.getByRole('tab', { name: /Projeto A Executando/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Projeto B Concluído/ })).toBeTruthy();
    expect(screen.getByRole('tab', { name: /Projeto B/ }).getAttribute('aria-selected')).toBe('true');
  });

  it('shows the selected project and routes tab selection and close without deleting catalog entries', () => {
    const onSelect = vi.fn();
    const onClose = vi.fn();
    const allOpenSnapshot = {
      ...snapshot,
      openProjectIds: ['project-a', 'project-b', 'project-c'],
      openProjectTabs: [
        { projectId: 'project-a', worktreeId: 'worktree-a' },
        { projectId: 'project-b', worktreeId: 'worktree-b' },
        { projectId: 'project-c', worktreeId: 'worktree-c' },
      ],
      availability: snapshot.availability.map((item) => item.projectId === 'project-c' ? { ...item, available: true } : item),
    };
    const props = { snapshot: allOpenSnapshot, busy: false, error: null, onAdd: vi.fn(), onCreateWorktree: vi.fn(), onOpen: vi.fn(), onSelect, onClose, onReassociate: vi.fn() };
    const view = render(<ProjectTabs {...props} windowContext={{ visibleProjectId: 'project-a', visibleWorktreeId: 'worktree-a', openProjectTabs: allOpenSnapshot.openProjectTabs }} />);

    for (const projectId of ['project-b', 'project-c', 'project-a']) {
      const name = projectId === 'project-a' ? 'Projeto A' : projectId === 'project-b' ? 'Projeto B' : 'Projeto C';
      fireEvent.click(screen.getByRole('tab', { name }));
      const worktreeId = projectId === 'project-a' ? 'worktree-a' : projectId === 'project-b' ? 'worktree-b' : 'worktree-c';
      expect(onSelect).toHaveBeenLastCalledWith(projectId, worktreeId);
      view.rerender(<ProjectTabs {...props} windowContext={{ visibleProjectId: projectId, visibleWorktreeId: worktreeId, openProjectTabs: allOpenSnapshot.openProjectTabs }} />);
      expect(screen.getByRole('tab', { name }).getAttribute('aria-selected')).toBe('true');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Fechar aba Projeto B' }));
    expect(onClose).toHaveBeenCalledWith('project-b', 'worktree-b');
  });

  it('reopens a catalog project and offers reassociation for a missing directory', () => {
    const onOpen = vi.fn();
    const onReassociate = vi.fn();
    render(<ProjectTabs snapshot={snapshot} windowContext={{ visibleProjectId: 'project-a', visibleWorktreeId: 'worktree-a', openProjectTabs: snapshot.openProjectTabs }} busy={false} error={null} onAdd={vi.fn()} onCreateWorktree={vi.fn()} onOpen={onOpen} onSelect={vi.fn()} onClose={vi.fn()} onReassociate={onReassociate} />);

    fireEvent.click(screen.getByRole('button', { name: /Projetos 3/ }));
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Selecionar' }));
    expect(onOpen).toHaveBeenCalledWith('project-a', 'worktree-a');

    fireEvent.click(screen.getByRole('button', { name: /Projetos 3/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Reassociar' }));
    expect(onReassociate).toHaveBeenCalledWith('project-c');
    expect(screen.getByText('Projetos cadastrados')).toBeTruthy();
  });

  it('renders and activates separate tabs for two worktrees sharing one project identity', () => {
    const onSelect = vi.fn();
    const sameProject = {
      ...snapshot,
      openProjectIds: ['project-a'],
      openProjectTabs: [
        { projectId: 'project-a', worktreeId: 'worktree-a' },
        { projectId: 'project-a', worktreeId: 'worktree-feature' },
      ],
      selectedProjectId: 'project-a',
      selectedWorktreeId: 'worktree-a',
      projects: [{
        ...snapshot.projects[0]!,
        worktrees: [
          ...snapshot.projects[0]!.worktrees,
          { id: 'worktree-feature', directory: 'C:\\Projetos\\feature', gitCommonDirectory: 'C:\\Projetos\\.git', selectedSessionId: 'ses_feature' },
        ],
      }],
    };
    render(<ProjectTabs snapshot={sameProject} windowContext={{ visibleProjectId: 'project-a', visibleWorktreeId: 'worktree-a', openProjectTabs: sameProject.openProjectTabs }} busy={false} error={null} onAdd={vi.fn()} onCreateWorktree={vi.fn()} onOpen={vi.fn()} onSelect={onSelect} onClose={vi.fn()} onReassociate={vi.fn()} />);

    expect(screen.getAllByRole('tab')).toHaveLength(2);
    const featureTab = screen.getByRole('tab', { name: /Projeto A · feature/ });
    fireEvent.click(featureTab);
    expect(onSelect).toHaveBeenCalledWith('project-a', 'worktree-feature');
  });

  it('offers existing worktrees and automatic worktree creation from the plus button', () => {
    const onCreateWorktree = vi.fn();
    const onSelect = vi.fn();
    const sameProject = {
      ...snapshot,
      selectedProjectId: 'project-a', selectedWorktreeId: 'worktree-a',
      projects: [{ ...snapshot.projects[0]!, worktrees: [...snapshot.projects[0]!.worktrees, { id: 'worktree-feature', directory: 'C:\\Projetos\\feature', gitCommonDirectory: null, selectedSessionId: null }] }, ...snapshot.projects.slice(1)],
    };
    render(<ProjectTabs snapshot={sameProject} windowContext={{ visibleProjectId: 'project-a', visibleWorktreeId: 'worktree-a', openProjectTabs: sameProject.openProjectTabs }} busy={false} error={null} onAdd={vi.fn()} onCreateWorktree={onCreateWorktree} onOpen={vi.fn()} onSelect={onSelect} onClose={vi.fn()} onReassociate={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar aba' }));
    fireEvent.click(screen.getByRole('button', { name: 'Abrir aba' }));
    expect(onSelect).toHaveBeenCalledWith('project-a', 'worktree-feature');
    fireEvent.click(screen.getByRole('button', { name: 'Adicionar aba' }));
    fireEvent.click(screen.getByRole('button', { name: 'Criar worktree automaticamente' }));
    expect(onCreateWorktree).toHaveBeenCalledWith('project-a', 'worktree-a');
  });
});
