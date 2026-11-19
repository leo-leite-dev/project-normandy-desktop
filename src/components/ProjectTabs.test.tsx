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
  selectedProjectId: 'project-a',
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
      windowContext={{ visibleProjectId: 'project-b', openProjectIds: snapshot.openProjectIds }}
      operationStatuses={{ 'project-a': 'running', 'project-b': 'completed' }}
      busy={false} error={null} onAdd={vi.fn()} onOpen={vi.fn()} onSelect={vi.fn()} onClose={vi.fn()} onReassociate={vi.fn()}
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
      availability: snapshot.availability.map((item) => item.projectId === 'project-c' ? { ...item, available: true } : item),
    };
    const props = { snapshot: allOpenSnapshot, busy: false, error: null, onAdd: vi.fn(), onOpen: vi.fn(), onSelect, onClose, onReassociate: vi.fn() };
    const view = render(<ProjectTabs {...props} windowContext={{ visibleProjectId: 'project-a', openProjectIds: allOpenSnapshot.openProjectIds }} />);

    for (const projectId of ['project-b', 'project-c', 'project-a']) {
      const name = projectId === 'project-a' ? 'Projeto A' : projectId === 'project-b' ? 'Projeto B' : 'Projeto C';
      fireEvent.click(screen.getByRole('tab', { name }));
      expect(onSelect).toHaveBeenLastCalledWith(projectId);
      view.rerender(<ProjectTabs {...props} windowContext={{ visibleProjectId: projectId, openProjectIds: allOpenSnapshot.openProjectIds }} />);
      expect(screen.getByRole('tab', { name }).getAttribute('aria-selected')).toBe('true');
    }
    fireEvent.click(screen.getByRole('button', { name: 'Fechar aba Projeto B' }));
    expect(onClose).toHaveBeenCalledWith('project-b');
  });

  it('reopens a catalog project and offers reassociation for a missing directory', () => {
    const onOpen = vi.fn();
    const onReassociate = vi.fn();
    render(<ProjectTabs snapshot={snapshot} windowContext={{ visibleProjectId: 'project-a', openProjectIds: snapshot.openProjectIds }} busy={false} error={null} onAdd={vi.fn()} onOpen={onOpen} onSelect={vi.fn()} onClose={vi.fn()} onReassociate={onReassociate} />);

    fireEvent.click(screen.getByRole('button', { name: /Projetos 3/ }));
    const rows = screen.getAllByRole('listitem');
    fireEvent.click(within(rows[0]!).getByRole('button', { name: 'Selecionar' }));
    expect(onOpen).toHaveBeenCalledWith('project-a');

    fireEvent.click(screen.getByRole('button', { name: /Projetos 3/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Reassociar' }));
    expect(onReassociate).toHaveBeenCalledWith('project-c');
    expect(screen.getByText('Projetos cadastrados')).toBeTruthy();
  });
});
