import { createRoot } from 'react-dom/client';
import '../styles/main.scss';
import { ProjectEnvironmentSection } from '../components/ProjectEnvironmentSection';

type InvokeFn = (command: string, args?: Record<string, unknown>, options?: unknown) => Promise<unknown>;

const repositoryRoot = 'C:\\Projetos\\exemplo-projeto';

const fixtures: Record<string, unknown> = {
  project_worktrees: {
    repositoryRoot,
    selectedDirectory: repositoryRoot,
    projectRelativePath: '',
    worktrees: [
      {
        path: repositoryRoot, projectDirectory: repositoryRoot, projectDirectoryAvailable: true,
        branch: 'main', head: 'a'.repeat(40), current: true, detached: false,
        dirty: true, changedFiles: 3, locked: false, prunable: false,
      },
      {
        path: 'C:\\Projetos\\exemplo-projeto-feature', projectDirectory: 'C:\\Projetos\\exemplo-projeto-feature', projectDirectoryAvailable: true,
        branch: 'feature/checkout', head: 'b'.repeat(40), current: false, detached: false,
        dirty: false, changedFiles: 0, locked: false, prunable: false,
      },
    ],
  },
  project_dev_scripts: {
    packageDirectory: repositoryRoot,
    packageManager: 'pnpm',
    scripts: [{ name: 'dev', packageManager: 'pnpm', packageDirectory: repositoryRoot }],
  },
  project_localhost_candidates: [
    { url: 'http://127.0.0.1:5173/', port: 5173, httpStatus: 200, verifiedForWorktree: true },
    { url: 'http://127.0.0.1:4173/', port: 4173, httpStatus: 200, verifiedForWorktree: false },
  ],
  project_dev_server_status: {
    state: 'running', url: 'http://localhost:5173', worktreePath: repositoryRoot,
    scriptName: 'dev', verifiedForWorktree: true, httpStatus: 200, error: null,
  },
};

const internals = window as unknown as { __TAURI_INTERNALS__?: { invoke: InvokeFn } };
internals.__TAURI_INTERNALS__ = {
  invoke: async (command: string) => {
    if (command in fixtures) return fixtures[command];
    throw new Error(`Comando sem fixture na prévia: ${command}`);
  },
};

const container = document.getElementById('root');
if (!container) throw new Error('Elemento #root ausente na prévia do Ambiente do Projeto.');

const style = document.createElement('style');
style.textContent = `
  body { overflow-y: auto; background: radial-gradient(ellipse at 33% -10%, rgba(12, 77, 143, .17), transparent 50%), #050b14; }
  #root { height: auto; min-height: 100vh; overflow: visible; }
  .preview-frame { width: 320px; margin: 20px auto; display: grid; gap: 10px; }
  .preview-note { margin: 0; padding: 7px 9px; border: 1px dashed #2a5875; border-radius: 7px; color: #8fd0e4; background: rgba(10, 26, 43, .8); font-size: 9px; line-height: 1.45; }
  .preview-panel { padding: 14px; height: auto; overflow: visible; }
`;
document.head.appendChild(style);

createRoot(container).render(
  <div className="preview-frame">
    <p className="preview-note" role="note">
      PRÉVIA VISUAL — worktrees, caminhos e servidores são dados fixados de demonstração; nenhuma operação nativa real será executada.
    </p>
    <div className="panel project-panel preview-panel">
      <ProjectEnvironmentSection activeDirectory={repositoryRoot} nativeAvailable onRepositoryRootChanged={() => undefined} />
    </div>
  </div>,
);
