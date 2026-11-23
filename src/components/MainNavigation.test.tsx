// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { MainNavigation } from './MainNavigation';

afterEach(cleanup);

it('navega pelas áreas principais e indica somente a seção ativa', () => {
  const onNavigate = vi.fn();
  render(<MainNavigation activeSection="chat" onNavigate={onNavigate} />);

  const chat = screen.getByRole('button', { name: 'Chat' });
  expect(chat.getAttribute('aria-current')).toBe('page');
  const threeD = screen.getByRole('button', { name: 'Modelos 3D' });
  expect((threeD as HTMLButtonElement).disabled).toBe(false);
  fireEvent.click(threeD);
  expect(onNavigate).toHaveBeenCalledWith('models3d');
  expect(screen.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'page')).toHaveLength(1);
  expect(screen.getAllByRole('button')).toHaveLength(7);
  for (const label of ['Projeto', 'Sessões', 'Espelho Vivo', 'QA Visual', 'Configurações']) {
    expect(screen.getByRole('button', { name: label })).toBeTruthy();
  }
  expect(screen.queryByRole('button', { name: 'Assets' })).toBeNull();
});
