// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConnectionBadge } from './ConnectionBadge';

afterEach(() => cleanup());

describe('ConnectionBadge', () => {
  it('keeps the healthy API indicator static across stable connected renders', () => {
    const props = {
      state: 'connected' as const,
      version: '2.2.5',
      endpoint: 'http://127.0.0.1:4400',
      otherInstanceDetected: false,
      onRetry: vi.fn(),
    };
    const view = render(<ConnectionBadge {...props} />);
    const badge = screen.getByRole('button', { name: /OpenCode conectado/ });
    const icon = badge.querySelector('svg');

    expect(badge.className).toContain('connection--connected');
    expect(icon?.classList.contains('spin')).toBe(false);
    expect(screen.getByText(/API 2\.2\.5/)).toBeTruthy();

    view.rerender(<ConnectionBadge {...props} />);
    expect(screen.getByRole('button', { name: /OpenCode conectado/ }).className).toContain('connection--connected');
    expect(badge.querySelector('svg')?.classList.contains('spin')).toBe(false);
    expect(props.onRetry).not.toHaveBeenCalled();
  });

  it('shows a spinner only while an actual health check is pending', () => {
    const props = {
      state: 'checking' as const,
      version: null,
      endpoint: null,
      otherInstanceDetected: false,
      onRetry: vi.fn(),
    };
    const { rerender } = render(<ConnectionBadge {...props} />);
    expect(screen.getByRole('button', { name: /Iniciando OpenCode/ }).querySelector('svg')?.classList.contains('spin')).toBe(true);
    rerender(<ConnectionBadge {...props} state="connected" version="2.2.5" endpoint="http://127.0.0.1:4400" />);
    expect(screen.getByRole('button', { name: /OpenCode conectado/ }).querySelector('svg')?.classList.contains('spin')).toBe(false);
  });
});
