import { Activity, AlertCircle, LoaderCircle, MonitorDown, WifiOff } from 'lucide-react';
import type { ConnectionState } from '../types';

interface Props {
  state: ConnectionState;
  version: string | null;
  endpoint: string | null;
  otherInstanceDetected: boolean;
  onRetry: () => void;
}

const label: Record<ConnectionState, string> = {
  checking: 'Iniciando OpenCode…', connected: 'OpenCode conectado', disconnected: 'OpenCode indisponível', error: 'Falha na conexão', web_preview: 'Prévia web',
};

export function ConnectionBadge({ state, version, endpoint, otherInstanceDetected, onRetry }: Props) {
  const Icon = state === 'connected' ? Activity : state === 'checking' ? LoaderCircle : state === 'error' ? AlertCircle : state === 'web_preview' ? MonitorDown : WifiOff;
  return (
    <button className={`connection connection--${state}`} onClick={onRetry} title={otherInstanceDetected ? 'Outra instância OpenCode detectada; Normandy usa uma instância isolada própria.' : 'Verificar o servidor OpenCode gerenciado'} aria-live="polite">
      <Icon size={16} className={state === 'checking' ? 'spin' : ''} />
      <span><strong>{label[state]}</strong><small>{state === 'connected' ? `API ${version ?? ''} · ${endpoint}` : state === 'web_preview' ? 'Sem IPC nativo' : 'Servidor local gerenciado'}</small></span>
    </button>
  );
}
