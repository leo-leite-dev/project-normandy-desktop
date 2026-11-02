// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ActivityPanel } from './ActivityPanel';
import type { SessionActivity } from '../types';

const pendingPermission: SessionActivity = {
  id: 'permission:per_fixture',
  sessionId: 'ses_fixture',
  kind: 'permission',
  title: 'Aguardando autorização',
  status: 'awaiting_authorization',
  timestamp: 1_700_000_000_000,
  permissionId: 'per_fixture',
  permission: 'shell',
  patterns: ['npm run typecheck'],
};

describe('painel de atividades reais', () => {
  afterEach(() => cleanup());

  it('expande detalhes de autorização e envia escolha explícita uma vez', async () => {
    const onPermissionResponse = vi.fn().mockResolvedValue(undefined);
    render(<ActivityPanel activities={[pendingPermission]} status="awaiting_authorization" activeSessionId="ses_fixture" permissionBusyId={null} onPermissionResponse={onPermissionResponse} />);
    fireEvent.click(screen.getByRole('button', { name: /Aguardando autorização/ }));
    expect(screen.getByText('npm run typecheck')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar uma vez' }));
    await waitFor(() => expect(onPermissionResponse).toHaveBeenCalledWith('per_fixture', 'once'));
  });

  it('mostra vazio quando não há sessão e nunca cria atividade fictícia', () => {
    const { container } = render(<ActivityPanel activities={[]} status="idle" activeSessionId={null} permissionBusyId={null} onPermissionResponse={vi.fn()} />);
    expect(screen.getByText('Aguardando sessão')).toBeTruthy();
    expect(container.querySelectorAll('li')).toHaveLength(0);
  });
});
