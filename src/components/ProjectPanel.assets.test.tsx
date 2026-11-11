// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const invokeMock = vi.hoisted(() => vi.fn());
vi.mock('@tauri-apps/api/core', () => ({ invoke: invokeMock }));
vi.mock('@tauri-apps/api/event', () => ({ listen: vi.fn(async () => vi.fn()) }));

import { ProjectPanel } from './ProjectPanel';
import { WorkspaceSectionContext } from './WorkspaceSectionContext';
import { rememberProjectAssetDirectory } from '../services/project-environment';
import { openCodeSessionDisplayState } from '../services/session-status';

const savedAsset = {
  assetId: 'a'.repeat(64), profileId: 'project' as const, projectId: 'f'.repeat(64), filename: 'saved.png',
  mime: 'image/png', size: 10, sha256: 'a'.repeat(64), addedAt: 100, available: true,
  fileAvailable: true, referenceCount: 0, exports: [],
};

const contextValue = {
  section: 'assets' as const, mirror: null, portraitUrl: null, mirrorLoading: false, mirrorError: null,
  personalConnection: 'connected' as const, navigate: vi.fn(), refreshMirror: vi.fn(), openMirrorControls: vi.fn(),
};

describe('integração da aba Assets no workspace', () => {
  beforeEach(() => {
    invokeMock.mockReset();
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [savedAsset];
      if (command === 'project_worktree_images') return [];
      throw new Error(`unexpected command ${command}`);
    });
    rememberProjectAssetDirectory('C:/repo', 'C:/repo');
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it('abre a biblioteca privada do projeto e apresenta seus Assets na nova aba', async () => {
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={contextValue}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' }));
    expect(await screen.findByText('saved.png')).toBeTruthy();
    expect(screen.getByRole('region', { name: 'Assets do Projeto' })).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' });
    expect(invokeMock).toHaveBeenCalledWith('project_worktree_images', { worktreeDirectory: 'C:/repo' });
  });

  it('mostra a mesma biblioteca na aba Projeto, logo abaixo do Ambiente e antes dos screenshots', async () => {
    invokeMock.mockImplementation(async (command: string) => {
      if (command === 'project_assets_list') return [savedAsset];
      if (command === 'project_worktree_images') return [];
      if (command === 'project_worktrees') return {
        repositoryRoot: 'C:/repo', selectedDirectory: 'C:/repo', projectRelativePath: '',
        worktrees: [{ path: 'C:/repo', projectDirectory: 'C:/repo', branch: 'main', head: 'a'.repeat(40), current: true,
          projectDirectoryAvailable: true, detached: false, dirty: false, changedFiles: 0, locked: false, prunable: false }],
      };
      if (command === 'project_dev_scripts') return { packageDirectory: 'C:/repo', packageManager: 'npm', scripts: [] };
      if (command === 'project_localhost_candidates') return [];
      if (command === 'project_dev_server_status') return { state: 'stopped', url: null, worktreePath: null, scriptName: null, verifiedForWorktree: false, httpStatus: null, error: null };
      throw new Error(`unexpected command ${command}`);
    });
    const sessions: Array<{ id: string; title: string }> = [];
    render(<WorkspaceSectionContext.Provider value={{ ...contextValue, section: 'project' }}>
      <ProjectPanel project="C:/repo" sessions={sessions} activeSession={null} nativeAvailable onPick={vi.fn()}
        onSelectSession={vi.fn()} onRenameSession={vi.fn()} onDeleteSession={vi.fn()} isSessionRunning={() => false}
        getSessionDisplayStatus={(id) => openCodeSessionDisplayState({ id, title: id })} onOpenInstructions={vi.fn()}
        onRefreshInstructionStatus={vi.fn().mockResolvedValue(undefined)} />
    </WorkspaceSectionContext.Provider>);

    await waitFor(() => expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' }));
    expect(await screen.findByText('saved.png')).toBeTruthy();
    const environment = screen.getByRole('region', { name: 'Ambiente do Projeto' });
    const assets = screen.getByRole('region', { name: 'Assets do Projeto' });
    const screenshots = screen.getByRole('region', { name: 'Screenshots do projeto' });
    expect(environment.compareDocumentPosition(assets) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(assets.compareDocumentPosition(screenshots) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(invokeMock).toHaveBeenCalledWith('project_assets_list', { directory: 'C:/repo' });
  });
});
