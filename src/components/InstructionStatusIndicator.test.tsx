// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstructionContextStatus } from '../types';
import { InstructionStatusIndicator } from './InstructionStatusIndicator';

afterEach(() => cleanup());

function status(overrides: Partial<InstructionContextStatus> = {}): InstructionContextStatus {
  return {
    state: 'unconfirmed', personal: false, selectedDirectory: 'C:\\work\\app',
    workingDirectory: 'C:\\work\\app\\packages\\client', sessionId: 'ses_current',
    agentId: 'build', agentSource: 'resposta do agente registrada pelo OpenCode v2',
    agentMessageId: 'msg_assistant', agentRequestId: 'msg_user', lastRequestAt: 1_000,
    checkedAt: 2_000,
    files: [{ path: 'C:\\work\\app\\AGENTS.md', origin: 'AGENTS.md do diretório da sessão', appliesToSessionDirectory: true, sizeBytes: 72, modifiedAt: 1_500, changedAfterLastRequest: true }],
    confirmationSource: 'A API pública não retorna o inventário de instruções carregadas.', problems: [],
    ...overrides,
  };
}

describe('indicador de contexto de instruções', () => {
  it('exibe arquivo, diretório e agente observados, sem confundir arquivo encontrado com carregamento confirmado', () => {
    render(<InstructionStatusIndicator status={status()} personal={false} nativeAvailable onRetry={async () => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /AGENTS\.md encontrado/ }));
    expect(screen.getByRole('dialog', { name: 'Instruções da sessão' })).toBeTruthy();
    expect(screen.getByText('C:\\work\\app\\packages\\client')).toBeTruthy();
    expect(screen.getByText('build')).toBeTruthy();
    expect(screen.getByText('C:\\work\\app\\AGENTS.md')).toBeTruthy();
    expect(screen.getByText(/Atualizado desde a última requisição/)).toBeTruthy();
    expect(screen.getByText(/não informa quais arquivos foram incluídos/)).toBeTruthy();
    expect(screen.queryByText(/Carregamento confirmado/)).toBeNull();
  });

  it('representa arquivo ausente como estado neutro e erros como estado vermelho', () => {
    const { container } = render(<InstructionStatusIndicator status={status({ state: 'none', files: [] })} personal={false} nativeAvailable onRetry={async () => undefined} />);
    expect(container.querySelector('.instruction-status--none')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Nenhum arquivo AGENTS aplicável/ }));
    expect(screen.getByText(/Nenhum AGENTS.md aplicável foi encontrado/)).toBeTruthy();
    cleanup();
    const errorView = render(<InstructionStatusIndicator status={status({ state: 'error', problems: ['A sessão diverge do projeto selecionado.'] })} personal={false} nativeAvailable onRetry={async () => undefined} />);
    expect(errorView.container.querySelector('.instruction-status--error')).toBeTruthy();
  });

  it('mantém a conversa livre identificada como isolada e omite o indicador na prévia web', () => {
    render(<InstructionStatusIndicator status={status({ personal: true, state: 'none', files: [], selectedDirectory: 'C:\\app-data\\workspace' })} personal nativeAvailable onRetry={async () => undefined} />);
    expect(screen.getByRole('button', { name: /Instruções isoladas/ })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /Instruções isoladas/ }));
    expect(screen.getByText(/permanece isolado dos projetos/)).toBeTruthy();
    cleanup();
    const preview = render(<InstructionStatusIndicator status={null} personal={false} nativeAvailable={false} onRetry={async () => undefined} />);
    expect(preview.container.querySelector('.instruction-status')).toBeNull();
  });

  it('troca os detalhes junto com o projeto e não reaproveita o caminho anterior', () => {
    const projectA = status({ selectedDirectory: 'C:\\work\\a', files: [{ path: 'C:\\work\\a\\AGENTS.md', origin: 'projeto A', appliesToSessionDirectory: true, sizeBytes: 10, modifiedAt: 1_000, changedAfterLastRequest: false }] });
    const projectB = status({ selectedDirectory: 'C:\\work\\b', workingDirectory: 'C:\\work\\b', files: [{ path: 'C:\\work\\b\\AGENTS.md', origin: 'projeto B', appliesToSessionDirectory: true, sizeBytes: 20, modifiedAt: 1_500, changedAfterLastRequest: false }] });
    const view = render(<InstructionStatusIndicator status={projectA} personal={false} nativeAvailable onRetry={async () => undefined} />);
    view.rerender(<InstructionStatusIndicator status={projectB} personal={false} nativeAvailable onRetry={async () => undefined} />);
    fireEvent.click(screen.getByRole('button', { name: /AGENTS\.md encontrado/ }));
    expect(screen.getByText('C:\\work\\b\\AGENTS.md')).toBeTruthy();
    expect(screen.queryByText('C:\\work\\a\\AGENTS.md')).toBeNull();
  });

  it('permite repetir uma verificação que terminou em erro', async () => {
    const retry = vi.fn().mockResolvedValue(undefined);
    render(<InstructionStatusIndicator status={status({ state: 'error', problems: ['Timeout de fixture'] })} personal={false} nativeAvailable onRetry={retry} />);
    fireEvent.click(screen.getByRole('button', { name: /Problema nas instruções/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Tentar novamente' }));
    await waitFor(() => expect(retry).toHaveBeenCalledOnce());
  });
});
