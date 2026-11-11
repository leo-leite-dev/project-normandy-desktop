import type { ConnectionState, SessionExecutionStatus, TaskProgressSnapshot } from '../types';

interface Props {
  progress: TaskProgressSnapshot;
  executionStatus: SessionExecutionStatus;
  sessionId: string | null;
  connection: ConnectionState;
}

/** Shim inerte para preservar o ponto de integração sem renderizar progresso paralelo. */
export function TaskProgressPanel(_props: Props): null {
  return null;
}
