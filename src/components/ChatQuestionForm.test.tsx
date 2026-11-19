// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenCodePendingForm } from '../services/opencode-forms';
import { ChatQuestionForm } from './ChatQuestionForm';

const form: OpenCodePendingForm = {
  id: 'frm_visual_1',
  sessionID: 'ses_visual_1',
  title: 'Definir o painel',
  state: 'pending',
  fields: [
    {
      key: 'layout', type: 'string', title: 'Layout', required: true, custom: true,
      options: [{ value: 'compact', label: 'Compacta', description: 'Mais conteúdo' }, { value: 'wide', label: 'Ampla' }],
    },
    {
      key: 'features', type: 'multiselect', title: 'Recursos', required: true, minItems: 1, custom: true,
      options: [{ value: 'nav', label: 'Navegação' }, { value: 'search', label: 'Busca' }],
    },
  ],
};

describe('perguntas Forms no Chat', () => {
  afterEach(() => cleanup());

  it('envia alternativas, seleção múltipla e texto personalizado ao formulário atual', async () => {
    const user = userEvent.setup();
    const onReply = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn().mockResolvedValue(undefined);
    render(<ChatQuestionForm form={form} connected onReply={onReply} onCancel={onCancel} />);

    await user.click(screen.getByRole('button', { name: /Compacta/ }));
    await user.type(screen.getByRole('textbox', { name: 'Outra resposta' }), 'Fluida');
    await user.click(screen.getByRole('checkbox', { name: 'Navegação' }));
    await user.type(screen.getByRole('textbox', { name: 'Adicionar resposta personalizada' }), 'Relatórios');
    await user.click(screen.getByRole('button', { name: 'Responder e continuar' }));

    expect(onReply).toHaveBeenCalledWith({ layout: 'Fluida', features: ['nav', 'Relatórios'] });
    expect(onCancel).not.toHaveBeenCalled();
  });

  it('bloqueia resposta obrigatória vazia e cancela pelo ID do mesmo formulário', async () => {
    const user = userEvent.setup();
    const onReply = vi.fn().mockResolvedValue(undefined);
    const onCancel = vi.fn().mockResolvedValue(undefined);
    render(<ChatQuestionForm form={form} connected onReply={onReply} onCancel={onCancel} />);

    expect((screen.getByRole('button', { name: 'Responder e continuar' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Cancelar pergunta' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onReply).not.toHaveBeenCalled();
  });

  it('mantém opções desabilitadas sem ligação e expõe falha sem descartar os campos', async () => {
    const user = userEvent.setup();
    const onReply = vi.fn().mockRejectedValue(new Error('Form já resolvido'));
    const onCancel = vi.fn();
    const { rerender } = render(<ChatQuestionForm form={form} connected={false} onReply={onReply} onCancel={onCancel} />);
    expect((screen.getByRole('button', { name: /Compacta/ }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Reconectando ao OpenCode/)).toBeTruthy();
    rerender(<ChatQuestionForm form={form} connected onReply={onReply} onCancel={onCancel} />);
    await user.click(screen.getByRole('button', { name: /Compacta/ }));
    await user.click(screen.getByRole('checkbox', { name: 'Navegação' }));
    await user.click(screen.getByRole('button', { name: 'Responder e continuar' }));
    expect((await screen.findByRole('alert')).textContent).toContain('Form já resolvido');
    expect(screen.getByRole('button', { name: /Compacta/ }).getAttribute('aria-pressed')).toBe('true');
    expect(onCancel).not.toHaveBeenCalled();
  });
});
