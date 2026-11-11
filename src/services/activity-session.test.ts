import { describe, expect, it } from 'vitest';
import { sessionActivityKey } from './activity-session';

describe('escopo das atividades OpenCode', () => {
  it('isola sessões do projeto por diretório/worktree e normaliza caminhos Windows', () => {
    const mainWorktree = sessionActivityKey('project', 'ses_same', 'C:\\Projects\\app');
    const normalizedMain = sessionActivityKey('project', 'ses_same', 'c:/projects/app/');
    const verbatimMain = sessionActivityKey('project', 'ses_same', '\\\\?\\C:\\Projects\\app');
    const linkedWorktree = sessionActivityKey('project', 'ses_same', 'C:\\Projects\\app-feature');

    expect(normalizedMain).toBe(mainWorktree);
    expect(verbatimMain).toBe(mainWorktree);
    expect(linkedWorktree).not.toBe(mainWorktree);
  });

  it('mantém o perfil pessoal separado dos diretórios de projeto', () => {
    expect(sessionActivityKey('personal', 'ses_same', 'C:\\Personal'))
      .not.toBe(sessionActivityKey('project', 'ses_same', 'C:\\Personal'));
    expect(sessionActivityKey('personal', 'ses_same', 'C:\\Personal'))
      .toBe(sessionActivityKey('personal', 'ses_same', 'C:\\Other'));
  });
});
