import { describe, expect, it, vi } from 'vitest';
import { MAX_WORKSPACE_SLOTS, WorkspaceSlotsStore, type WorkspaceSlotAssignment } from './workspace-slots';
import { TaskCoordinator } from './task-coordinator';
import { workspaceStateStore } from './workspace-state';

const assignment = (projectId: string, worktreeId: string, sessionId: string | null = null): WorkspaceSlotAssignment => ({
  projectId, worktreeId, sessionId,
});

describe('WorkspaceSlotsStore', () => {
  it('starts with six empty slots and no focused card', () => {
    const store = new WorkspaceSlotsStore();
    const snapshot = store.get();
    expect(snapshot.slots).toHaveLength(MAX_WORKSPACE_SLOTS);
    expect(snapshot.slots.every((slot) => slot === null)).toBe(true);
    expect(snapshot.focusedIndex).toBeNull();
  });

  it('assigns independent worktrees to slots without mixing contexts', () => {
    const store = new WorkspaceSlotsStore();
    expect(store.assign(0, assignment('project-a', 'tree-1', 'session-1'))).toBe(true);
    expect(store.assign(1, assignment('project-a', 'tree-2', 'session-2'))).toBe(true);
    expect(store.assign(2, assignment('project-b', 'tree-3'))).toBe(true);

    expect(store.get().slots[0]).toMatchObject({ projectId: 'project-a', worktreeId: 'tree-1', sessionId: 'session-1' });
    expect(store.get().slots[1]).toMatchObject({ projectId: 'project-a', worktreeId: 'tree-2', sessionId: 'session-2' });
    expect(store.get().slots[2]).toMatchObject({ projectId: 'project-b', worktreeId: 'tree-3', sessionId: null });
    expect(store.get().focusedIndex).toBe(2);
  });

  it('refuses the same worktree in two slots and invalid indexes', () => {
    const store = new WorkspaceSlotsStore();
    expect(store.assign(0, assignment('project-a', 'tree-1'))).toBe(true);
    expect(store.assign(3, assignment('project-a', 'tree-1'))).toBe(false);
    expect(store.assign(-1, assignment('project-c', 'tree-x'))).toBe(false);
    expect(store.assign(MAX_WORKSPACE_SLOTS, assignment('project-c', 'tree-x'))).toBe(false);
    expect(store.assign(4, assignment('', 'tree-x'))).toBe(false);
    expect(store.findSlotIndex('project-a', 'tree-1')).toBe(0);
    expect(store.findSlotIndex('project-a', 'missing')).toBeNull();
  });

  it('reuses the existing slot when the same worktree is opened again', () => {
    const store = new WorkspaceSlotsStore();
    store.assign(2, assignment('project-a', 'tree-1'));
    const index = store.openInFirstFreeSlot(assignment('project-a', 'tree-1'));
    expect(index).toBe(2);
    expect(store.get().focusedIndex).toBe(2);
    expect(store.get().slots.filter((slot) => slot !== null)).toHaveLength(1);
  });

  it('fills free slots and reports null when all six are occupied', () => {
    const store = new WorkspaceSlotsStore();
    for (let index = 0; index < MAX_WORKSPACE_SLOTS; index += 1) {
      expect(store.openInFirstFreeSlot(assignment('project', `tree-${index}`))).toBe(index);
    }
    expect(store.openInFirstFreeSlot(assignment('project', 'tree-extra'))).toBeNull();
    expect(store.get().slots.every((slot) => slot !== null)).toBe(true);
  });

  it('keeps session selection independent per slot', () => {
    const store = new WorkspaceSlotsStore();
    store.assign(0, assignment('project-a', 'tree-1', 'session-a'));
    store.assign(1, assignment('project-a', 'tree-2', 'session-b'));
    store.setSession(0, 'session-a2');
    expect(store.get().slots[0]?.sessionId).toBe('session-a2');
    expect(store.get().slots[1]?.sessionId).toBe('session-b');
    store.setSession(1, null);
    expect(store.get().slots[0]?.sessionId).toBe('session-a2');
    expect(store.get().slots[1]?.sessionId).toBeNull();
  });

  it('does not attach a late-created session to a slot that was reassigned meanwhile', () => {
    const store = new WorkspaceSlotsStore();
    store.assign(0, assignment('project-a', 'tree-1', null));
    store.assign(0, assignment('project-b', 'tree-2', 'session-b'));
    expect(store.setSessionForWorkspace(0, 'project-a', 'tree-1', 'late-session-a')).toBe(false);
    expect(store.get().slots[0]).toMatchObject({ projectId: 'project-b', worktreeId: 'tree-2', sessionId: 'session-b' });
  });

  it('closes only the requested slot and clears its focus', () => {
    const store = new WorkspaceSlotsStore();
    store.assign(0, assignment('project-a', 'tree-1'));
    store.assign(1, assignment('project-a', 'tree-2'));
    store.focus(0);
    store.close(0);
    expect(store.get().slots[0]).toBeNull();
    expect(store.get().slots[1]).not.toBeNull();
    expect(store.get().focusedIndex).toBeNull();
    store.close(0);
    expect(store.get().slots[1]).not.toBeNull();
  });

  it('notifies subscribers only on real changes and supports unsubscribe', () => {
    const store = new WorkspaceSlotsStore();
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    store.assign(0, assignment('project-a', 'tree-1'));
    expect(listener).toHaveBeenCalledTimes(1);
    store.setSession(0, null);
    expect(listener).toHaveBeenCalledTimes(1);
    store.focus(0);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    store.assign(1, assignment('project-a', 'tree-2'));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('keeps the snapshot reference stable until the next mutation for useSyncExternalStore', () => {
    const store = new WorkspaceSlotsStore();
    const before = store.get();
    expect(store.get()).toBe(before);
    store.assign(0, assignment('project-a', 'tree-1'));
    const after = store.get();
    expect(after).not.toBe(before);
    expect(store.get()).toBe(after);
  });

  it('preserves a coordinated task when its card is closed', () => {
    workspaceStateStore.reset();
    const slots = new WorkspaceSlotsStore();
    const coordinator = new TaskCoordinator();
    const context = { instance: 'project' as const, projectId: 'project-a', worktreeId: 'tree-a', directory: 'C:\\Projects\\A' };
    slots.assign(0, assignment(context.projectId, context.worktreeId, 'session-a'));
    coordinator.begin(context, {
      operationId: 'operation-preserved', sessionId: 'session-a', kind: 'chat',
      providerId: 'provider', modelId: 'model', variant: null, agentId: null,
    });

    slots.close(0);
    expect(slots.get().slots[0]).toBeNull();
    expect(coordinator.getOperation(context, 'operation-preserved')?.status).toBe('preparing');
    workspaceStateStore.reset();
  });
});
