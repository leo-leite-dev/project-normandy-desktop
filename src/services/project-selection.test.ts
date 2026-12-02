import { describe, expect, it } from 'vitest';
import { applyProjectFolderSelection, type ProjectSelectionState } from './project-selection';

describe('seleção de contexto de projeto', () => {
  const personalConversation: ProjectSelectionState = {
    projectRoot: '',
    selectedWorktreeDirectory: null,
    personalMode: true,
    sessionId: 'ses-personal-current',
  };

  it.each([null, undefined, '', '   ', ['C:\\Projetos\\invalido']])(
    'preserva integralmente a Conversa livre quando o seletor não confirma uma pasta (%j)',
    (selection) => {
      expect(applyProjectFolderSelection(personalConversation, selection)).toBe(personalConversation);
    },
  );

  it('só sai da Conversa livre e limpa a sessão atual depois de uma pasta escolhida', () => {
    expect(applyProjectFolderSelection(personalConversation, 'C:\\Projetos\\jogo')).toEqual({
      projectRoot: 'C:\\Projetos\\jogo',
      selectedWorktreeDirectory: null,
      personalMode: false,
      sessionId: null,
    });
  });
});
