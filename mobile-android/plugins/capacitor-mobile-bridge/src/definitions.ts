export interface PairResult {
  paired: boolean;
  deviceId: string;
  expiresAtUnixMs: number;
}

export interface HealthResult {
  authState: 'unpaired' | 'expired' | 'authenticated';
  authenticated: boolean;
  healthy: boolean;
  apiVersion: number;
}

export interface PendingRequestIdentity {
  requestId: string;
  contextRevision: number;
  target: {
    instance: 'project';
    projectId: string;
    worktreeId: string;
    sessionId: string;
    modelProviderId: string;
    modelId: string;
    modelVariant: string | null;
  };
}

export interface MobileBridgePlugin {
  pair(options: { invitationUrl: string }): Promise<PairResult>;
  health(): Promise<HealthResult>;
  catalog(): Promise<{ targets: unknown[] }>;
  context(): Promise<unknown>;
  history(): Promise<unknown>;
  select(options: { projectId: string; worktreeId: string; sessionId: string | null; model: { providerId: string; modelId: string; variant: string | null } | null }): Promise<unknown>;
  createSession(options: { projectId: string; worktreeId: string; title: string; model: { providerId: string; modelId: string; variant: string | null } }): Promise<unknown>;
  deleteSession(options: { projectId: string; worktreeId: string; sessionId: string }): Promise<unknown>;
  submitMessage(options: { requestId: string; contextRevision: number; text: string }): Promise<unknown>;
  messageStatus(options: { requestId: string }): Promise<unknown>;
  savePendingRequest(options: PendingRequestIdentity): Promise<{ saved: boolean }>;
  pendingRequests(): Promise<{ requests: unknown[] }>;
  clearPendingRequest(options: { requestId: string }): Promise<{ cleared: boolean }>;
  disconnect(): Promise<{ disconnected: boolean }>;
}
