export const MAX_WORKSPACE_SLOTS = 6;

export interface WorkspaceSlotAssignment {
  projectId: string;
  worktreeId: string;
  sessionId: string | null;
}

export type WorkspaceSlotState = WorkspaceSlotAssignment;

export interface WorkspaceSlotsSnapshot {
  slots: readonly (WorkspaceSlotState | null)[];
  focusedIndex: number | null;
}

function emptySnapshot(): WorkspaceSlotsSnapshot {
  return {
    slots: Array.from({ length: MAX_WORKSPACE_SLOTS }, () => null),
    focusedIndex: null,
  };
}

function sameAssignment(slot: WorkspaceSlotState | null, projectId: string, worktreeId: string): boolean {
  return slot !== null && slot.projectId === projectId && slot.worktreeId === worktreeId;
}

export class WorkspaceSlotsStore {
  private state: WorkspaceSlotsSnapshot = emptySnapshot();
  private readonly listeners = new Set<() => void>();

  get(): WorkspaceSlotsSnapshot {
    return this.state;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  findSlotIndex(projectId: string, worktreeId: string): number | null {
    const index = this.state.slots.findIndex((slot) => sameAssignment(slot, projectId, worktreeId));
    return index >= 0 ? index : null;
  }

  assign(index: number, assignment: WorkspaceSlotAssignment): boolean {
    if (!Number.isSafeInteger(index) || index < 0 || index >= MAX_WORKSPACE_SLOTS) return false;
    if (!assignment.projectId || !assignment.worktreeId) return false;
    const existing = this.findSlotIndex(assignment.projectId, assignment.worktreeId);
    if (existing !== null && existing !== index) return false;
    const slots = [...this.state.slots];
    slots[index] = { ...assignment };
    this.commit({ ...this.state, slots, focusedIndex: index });
    return true;
  }

  openInFirstFreeSlot(assignment: WorkspaceSlotAssignment): number | null {
    const existing = this.findSlotIndex(assignment.projectId, assignment.worktreeId);
    if (existing !== null) {
      this.focus(existing);
      return existing;
    }
    const index = this.state.slots.findIndex((slot) => slot === null);
    if (index < 0) return null;
    return this.assign(index, assignment) ? index : null;
  }

  close(index: number): void {
    if (!this.state.slots[index]) return;
    const slots = [...this.state.slots];
    slots[index] = null;
    const focusedIndex = this.state.focusedIndex === index ? null : this.state.focusedIndex;
    this.commit({ ...this.state, slots, focusedIndex });
  }

  setSession(index: number, sessionId: string | null): void {
    const slot = this.state.slots[index];
    if (!slot || slot.sessionId === sessionId) return;
    const slots = [...this.state.slots];
    slots[index] = { ...slot, sessionId };
    this.commit({ ...this.state, slots });
  }

  setSessionForWorkspace(index: number, projectId: string, worktreeId: string, sessionId: string | null): boolean {
    if (!sameAssignment(this.state.slots[index] ?? null, projectId, worktreeId)) return false;
    this.setSession(index, sessionId);
    return true;
  }

  focus(index: number): void {
    if (!this.state.slots[index] || this.state.focusedIndex === index) return;
    this.commit({ ...this.state, focusedIndex: index });
  }

  private commit(next: WorkspaceSlotsSnapshot): void {
    this.state = {
      ...next,
      slots: [...next.slots],
    };
    for (const listener of this.listeners) listener();
  }
}

export const workspaceSlotsStore = new WorkspaceSlotsStore();
